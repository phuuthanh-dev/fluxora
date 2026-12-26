import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { executableWorkflowNodeTypes, getSharedNodeConfigurationFields, isDataTransformNode, workflowNodeTypes } from "@workflow/contracts";
import { getOperationMetadata } from "@workflow/contracts/dist/operation-metadata";
import { executeGoogleCalendar, listCalendarEvents } from "./google-calendar";
import { executeNotionSearch } from "./notion-search";
import { executeNode } from "./execution.service";
import { NodeFailure } from "./node-failure";
import { getConnectorExecutor, registeredConnectorNodeTypes } from "./connector-executors";
import { redactValue } from "./redaction";

test("metadata distinguishes node test behavior and describes only the history filter", () => {
  for (const type of workflowNodeTypes) {
    const metadata = getOperationMetadata(type)!;
    const executable = executableWorkflowNodeTypes.includes(type as typeof executableWorkflowNodeTypes[number]);
    const expected = !executable ? "unavailable" : (type === "action.edit-fields" || type === "action.merge" || isDataTransformNode(type)) ? "transform" : type.startsWith("action.") ? "provider-sample" : type.startsWith("trigger.") ? "trigger-data" : type.startsWith("condition.") ? "condition" : "approval";
    assert.equal(metadata.mockBehavior, expected, type);
    assert.equal(metadata.historyRedaction, executable ? "key-based" : "not-applicable", type);
  }
  // History filtering is a backend behavior, not a guarantee about free text.
  assert.deepEqual(redactValue({ accessToken: "fixture-secret", note: "fixture-secret", nested: { password: "fixture-password" } }), {
    accessToken: "[REDACTED]", note: "fixture-secret", nested: { password: "[REDACTED]" },
  });
});

test("condition and approval test behavior uses the local runner", async () => {
  const credentials = new Proxy({}, { get() { throw new Error("Mock must not read credentials"); } }) as never;
  const condition = { id: "condition", type: "condition.if" as const, position: { x: 0, y: 0 }, config: { left: "same", operator: "equals", right: "same" } };
  const approval = { id: "approval", type: "approval.request" as const, position: { x: 0, y: 0 }, config: { message: "Review" } };
  assert.equal(getOperationMetadata(condition.type)?.mockBehavior, "condition");
  assert.equal((await executeNode(condition, condition.config, {}, "mock", "workspace", credentials, "execution")).route, "true");
  assert.equal(getOperationMetadata(approval.type)?.mockBehavior, "approval");
  assert.equal((await executeNode(approval, approval.config, {}, "mock", "workspace", credentials, "execution")).status, "waiting");
});

test("each executable node has a registry executor, dispatcher branch or shared trigger branch", () => {
  const source = ts.createSourceFile("execution.service.ts", readFileSync(join(__dirname, "execution.service.ts"), "utf8"), ts.ScriptTarget.Latest, true);
  const dispatch = source.statements.find((statement): statement is ts.FunctionDeclaration => ts.isFunctionDeclaration(statement) && statement.name?.text === "executeNode");
  assert.ok(dispatch?.body);
  const branches = new Set<string>();
  let sharedTriggers = false;
  let sharedDataTransforms = false;
  const isNodeType = (node: ts.Node) => ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "node" && node.name.text === "type";
  const visit = (node: ts.Node) => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) {
      if (isNodeType(node.left) && ts.isStringLiteral(node.right)) branches.add(node.right.text);
      if (isNodeType(node.right) && ts.isStringLiteral(node.left)) branches.add(node.left.text);
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "startsWith" && isNodeType(node.expression.expression) && node.arguments.length === 1) {
      const argument = node.arguments[0];
      if (argument && ts.isStringLiteral(argument) && argument.text === "trigger.") sharedTriggers = true;
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "isDataTransformNode" && node.arguments[0] && isNodeType(node.arguments[0])) sharedDataTransforms = true;
    ts.forEachChild(node, visit);
  };
  visit(dispatch.body);
  assert.equal(sharedTriggers, true);
  assert.equal(sharedDataTransforms, true);
  for (const type of registeredConnectorNodeTypes) {
    assert.ok(executableWorkflowNodeTypes.includes(type), type);
    assert.equal(branches.has(type), false, `${type} has duplicate handlers`);
    assert.equal(getOperationMetadata(type)?.availability, "executable", type);
  }
  for (const type of executableWorkflowNodeTypes.filter((candidate) => candidate.startsWith("action.") && candidate !== "action.edit-fields" && candidate !== "action.merge" && !isDataTransformNode(candidate))) assert.ok(getConnectorExecutor(type), `${type} is missing from the action registry`);
  for (const type of executableWorkflowNodeTypes) assert.ok(type.startsWith("trigger.") ? sharedTriggers : branches.has(type) || isDataTransformNode(type) && sharedDataTransforms || getConnectorExecutor(type), `missing executor: ${type}`);
  for (const type of ["__proto__", "toString", "action.facebook-meta", "action.imaginary"]) assert.equal(getConnectorExecutor(type), undefined);
});

test("catalog executable nodes reach a mock handler without reading credentials", async () => {
  const credentials = new Proxy({}, { get() { throw new Error("Mock execution attempted to read a credential"); } }) as never;
  for (const type of workflowNodeTypes) {
    const node = { id: "test", type, position: { x: 0, y: 0 }, config: {} };
    try {
      const result = await executeNode(node, {}, {}, "mock", "synthetic-workspace", credentials, "synthetic-execution");
      assert.ok(executableWorkflowNodeTypes.includes(type as typeof executableWorkflowNodeTypes[number]), `${type} is planned but executed`);
      assert.ok(result.status === "succeeded" || result.status === "waiting", `${type} returned an unexpected status`);
    } catch (error) {
      assert.ok(error instanceof NodeFailure, `${type} raised an unexpected error: ${error instanceof Error ? error.message : String(error)}`);
      if (executableWorkflowNodeTypes.includes(type as typeof executableWorkflowNodeTypes[number])) assert.notEqual(error.code, "NODE_UNAVAILABLE", `${type} is declared executable but has no mock handler`);
      else assert.equal(error.code, "NODE_UNAVAILABLE", `${type} is planned but did not fail closed`);
    }
  }
});

test("trigger metadata describes the common output wrapper without assuming a provider payload", async () => {
  const credentials = new Proxy({}, { get() { throw new Error("Trigger dispatch must not read credentials"); } }) as never;
  const payload = { source: "synthetic", data: { id: 1 } };
  const configurations: Record<string, Record<string, unknown>> = {
    "trigger.gitlab.pipeline": { project: "42", status: "all" },
    "trigger.gitlab.merge-request": { project: "42", action: "all" },
    "trigger.jira.issue": { credentialId: "cred", project: "10001", event: "jira:issue_created" },
    "trigger.slack.event": { credentialId: "cred", channel: "CEXAMPLE", event: "app_mention" },
    "trigger.cron": { expression: "0 9 * * *", timezone: "UTC" },
    "trigger.google-calendar.event": { credentialId: "cred", calendarId: "primary", event: "created", pollMinutes: "5" },
    "trigger.notion.page": { credentialId: "cred", resourceId: "00000000-0000-4000-8000-000000000001", event: "created", pollMinutes: "5" },
    "trigger.airtable.record": { credentialId: "cred", baseId: "app12345678901234", tableId: "tbl12345678901234", fieldId: "fld12345678901234", pollMinutes: "5" },
    "trigger.google-sheets.row": { credentialId: "cred", resourceId: "sheet", sheetName: "Sheet1", keyColumn: "ID", pollMinutes: "5" },
    "trigger.google-drive.file": { credentialId: "cred", resourceId: "folder", resourceType: "folder", event: "created", pollMinutes: "5" },
    "trigger.rss.new-item": { url: "https://example.test/feed.xml" },
    "trigger.steam.game-news": { appId: "620" },
    "trigger.telegram.update": { event: "message", chatMode: "all" },
    "trigger.vercel.deployment": { team: "personal", project: "prj_example", event: "deployment.created" },
    "trigger.trello.board-action": { boardId: "a".repeat(24), action: "all" },
    "trigger.sentry.issue-created": { installationId: "00000000-0000-4000-8000-000000000001", project: "example" },
  };
  for (const type of executableWorkflowNodeTypes.filter((candidate) => candidate.startsWith("trigger."))) {
    const config = configurations[type] ?? {};
    const node = { id: "trigger", type, position: { x: 0, y: 0 }, config };
    const metadata = getOperationMetadata(type);
    assert.ok(metadata && "knownFields" in metadata.output, type);
    assert.equal(metadata.mockBehavior, "trigger-data", type);
    assert.deepEqual(metadata.output.knownFields, ["received"], type);
    for (const mode of ["mock", "live"] as const) {
      const result = await executeNode(node, config, { trigger: payload }, mode, "workspace", credentials, "execution");
      assert.deepEqual(result.output, { received: payload }, `${type} ${mode}`);
    }
  }
});

test("approval and Drive metadata only describe common output fields", async () => {
  const credentials = new Proxy({}, { get() { throw new Error("Mock must not read credentials"); } }) as never;
  for (const [type, configs] of [
    ["approval.request", [{}]],
    ["action.google-drive", [{ operation: "list" }, { operation: "search" }, { operation: "uploadText", name: "example.txt" }, { operation: "downloadText", fileId: "example-file" }]],
  ] as const) {
    const metadata = getOperationMetadata(type);
    assert.ok(metadata && "knownFields" in metadata.output, type);
    assert.equal(metadata.mockBehavior, type === "approval.request" ? "approval" : "provider-sample", type);
    for (const config of configs) {
      const node = { id: "node", type, position: { x: 0, y: 0 }, config };
      const result = await executeNode(node, config, {}, "mock", "workspace", credentials, "execution");
      for (const field of metadata.output.knownFields) assert.ok(Object.hasOwn(result.output, field), `${type} is missing ${field}`);
    }
  }
});

test("notification receipt metadata matches successful mock output", async () => {
  const credentials = new Proxy({}, { get() { throw new Error("Mock must not read credentials"); } }) as never;
  for (const type of ["action.google-chat.webhook", "action.discord.webhook", "action.telegram.message", "action.telegram.reply", "action.telegram.edit-message"] as const) {
    const config = { message: "Example", content: "Example", text: "Example", chatId: "12345", messageId: "1" };
    const node = { id: "send", type, position: { x: 0, y: 0 }, config };
    const result = await executeNode(node, config, {}, "mock", "workspace", credentials, "execution");
    const metadata = getOperationMetadata(type);
    assert.ok(metadata && "knownFields" in metadata.output, type);
    for (const field of metadata.output.knownFields) assert.ok(Object.hasOwn(result.output, field), `${type} is missing ${field}`);
    assert.equal(result.output.mode, "mock", type);
  }
});

test("configured mock outputs contain the fields advertised by operation metadata", async () => {
  const credentials = new Proxy({}, { get() { throw new Error("Mock must not read credentials"); } }) as never;
  const cases = [
    ["action.airtable.list-records", { baseId: "app12345678901234", tableId: "tbl12345678901234" }],
    ["action.shopify.list-orders", { limit: 1 }],
    ["action.shopify.get-order", { resourceId: "gid://shopify/Order/123" }],
    ["action.shopify.list-products", { limit: 1 }],
    ["action.shopify.get-product", { resourceId: "gid://shopify/Product/123" }],
    ["action.shopify.create-product", { title: "Example", status: "DRAFT" }],
    ["action.shopify.update-product", { resourceId: "gid://shopify/Product/123", field: "title", title: "Example" }],
    ["action.shopify.delete-product", { resourceId: "gid://shopify/Product/123" }],
    ["action.shopify.create-order", { variantId: "gid://shopify/ProductVariant/123", quantity: 1 }],
    ["action.shopify.update-order", { resourceId: "gid://shopify/Order/123", note: "Example" }],
    ["action.shopify.delete-order", { resourceId: "gid://shopify/Order/123" }],
    ["action.airtable.get-record", { baseId: "app12345678901234", tableId: "tbl12345678901234", recordId: "rec12345678901234" }],
    ["action.airtable.create-record", { baseId: "app12345678901234", tableId: "tbl12345678901234", fields: [{ column: "Name", type: "text", value: "Example" }] }],
    ["action.airtable.update-record", { baseId: "app12345678901234", tableId: "tbl12345678901234", recordId: "rec12345678901234", fields: [{ column: "Name", type: "text", value: "Updated" }] }],
    ["action.notion.create-entry", { dataSourceId: "01234567-89ab-cdef-0123-456789abcdef", properties: [{ id: "title", type: "title", value: "Example" }] }],
    ["action.notion.update-entry", { dataSourceId: "01234567-89ab-cdef-0123-456789abcdef", pageId: "01234567-89ab-cdef-0123-456789abcdef", properties: [{ id: "title", type: "title", value: "Example" }] }],
    ["action.notion.append-block", { pageId: "01234567-89ab-cdef-0123-456789abcdef", content: "Example" }],
    ["action.gitlab.get-project", { project: "42" }],
    ["action.gitlab.list-issues", { project: "42" }],
    ["action.gitlab.get-issue", { project: "42", issue: "3" }],
    ["action.gitlab.create-issue", { project: "42", title: "Example" }],
    ["action.gitlab.add-comment", { project: "42", issue: "3", body: "Example" }],
    ["action.gitlab.update-issue", { project: "42", issue: "3", title: "Updated" }],
    ["action.gitlab.get-pipeline", { project: "42", pipeline: "3" }],
    ["action.gitlab.get-merge-request", { project: "42", mergeRequest: "3" }],
    ["action.jira.search-issues", { query: "", limit: 25 }],
    ["action.jira.create-issue", { project: "42", issueType: "3", summary: "Example" }],
    ["action.jira.get-issue", { issue: "TEST-1" }],
    ["action.jira.update-issue", { issue: "TEST-1", summary: "Updated" }],
    ["action.jira.add-comment", { issue: "TEST-1", comment: "Example" }],
    ["action.google-chat.webhook", { message: "Example message" }],
    ["action.discord.webhook", { content: "Example message" }],
    ["action.slack.webhook", { message: "Example message" }],
    ["action.slack.message", { channel: "CEXAMPLE123", message: "Example message" }],
    ["action.slack.update-message", { channel: "CEXAMPLE123", messageId: "1700000000.000001", message: "Updated" }],
    ["action.telegram.message", { chatId: "12345", text: "Example message" }],
    ["action.telegram.reply", { chatId: "12345", messageId: 1, text: "Example reply" }],
    ["action.telegram.edit-message", { chatId: "12345", messageId: 1, text: "Example edit" }],
    ["action.google-chat.oauth", { space: "spaces/example", message: "Example message" }],
    ["action.google-chat.reply", { space: "spaces/example", threadName: "spaces/example/threads/thread-1", message: "Example reply" }],
    ["action.google-chat.edit-message", { space: "spaces/example", messageName: "spaces/example/messages/message-1", message: "Example edit" }],
    ["action.google-drive", { operation: "list" }],
    ["action.gemini", { model: "example-model", prompt: "Example prompt", maxOutputTokens: 50 }],
    ["action.openai", { model: "example-model", prompt: "Example prompt", maxOutputTokens: 50 }],
    ["action.google-drive.get-file", { fileId: "synthetic-file" }],
    ["action.google-drive.create-folder", { name: "Example folder" }],
    ["action.google-docs.create", { title: "Example" }],
    ["action.google-docs.get", { documentId: "example-document" }],
    ["action.google-docs.update", { documentId: "example-document", operation: "append", text: "Example" }],
    ["action.mongodb", { database: "example", collection: "items" }],
    ["action.mongodb.insert", { database: "example", collection: "items", document: { name: "sample" } }],
    ["action.postgres.select", { schema: "public", table: "items" }],
    ["action.supabase.select", { table: "items" }],
    ["action.rss.read", { url: "https://example.test/feed.xml" }],
    ["action.http-request", { url: "https://example.test/", method: "GET" }],
    ["action.email", { to: "recipient@example.test", subject: "Example", body: "Example" }],
    ["action.notion.retrieve-page", { pageId: "01234567-89ab-cdef-0123-456789abcdef" }],
    ["action.trello.create-card", { boardId: "aaaaaaaaaaaaaaaaaaaaaaaa", listId: "bbbbbbbbbbbbbbbbbbbbbbbb", title: "Example" }],
    ["action.trello.get-card", { cardId: "cccccccccccccccccccccccc" }],
    ["action.trello.update-card", { cardId: "cccccccccccccccccccccccc", title: "Example" }],
    ["action.trello.move-card", { cardId: "cccccccccccccccccccccccc", boardId: "aaaaaaaaaaaaaaaaaaaaaaaa", listId: "bbbbbbbbbbbbbbbbbbbbbbbb" }],
    ["action.trello.archive-card", { cardId: "cccccccccccccccccccccccc" }],
    ["action.trello.add-comment", { cardId: "cccccccccccccccccccccccc", text: "Example" }],
    ["action.trello.add-label", { cardId: "cccccccccccccccccccccccc", labelId: "bbbbbbbbbbbbbbbbbbbbbbbb" }],
    ["action.trello.remove-label", { cardId: "cccccccccccccccccccccccc", labelId: "bbbbbbbbbbbbbbbbbbbbbbbb" }],
    ["action.trello.list-cards", { boardId: "aaaaaaaaaaaaaaaaaaaaaaaa" }],
    ["action.trello.find-cards", { boardId: "aaaaaaaaaaaaaaaaaaaaaaaa", query: "example", searchPagination: "pages", page: 0 }],
    ["action.sentry.get-issue", { organization: "example", project: "project", issueId: "123" }],
    ["action.vercel.public-deployment-lookup", { deploymentId: "dpl_example" }],
    ["action.reddit.list-posts", { subreddit: "example" }],
    ["action.github", { repository: "example/project", title: "Example issue" }],
    ["action.github.add-label", { repository: "example/project", issueNumber: 1, label: "example" }],
    ["action.github.add-comment", { repository: "example/project", issueNumber: 1, body: "Example" }],
    ["action.github.merge-pull-request", { repository: "example/project", pullRequestNumber: 1 }],
    ["action.github.list-issues", { repository: "example/project" }],
    ["action.github.get-issue", { repository: "example/project", issueNumber: 1 }],
    ["action.github.update-issue", { repository: "example/project", issueNumber: 1, field: "title", title: "Updated" }],
    ["action.github.list-pull-requests", { repository: "example/project" }],
    ["action.github.get-pull-request", { repository: "example/project", pullRequestNumber: 1 }],
    ["action.discord.get-message", { channelId: "123456789012345678", messageId: "123456789012345679" }],
    ["action.discord.list-messages", { channelId: "123456789012345678" }],
    ["action.discord.send-message", { channelId: "123456789012345678", content: "Sample" }],
    ["action.discord.edit-message", { channelId: "123456789012345678", messageId: "123456789012345679", content: "Sample" }],
    ["action.discord.delete-message", { channelId: "123456789012345678", messageId: "123456789012345679" }],
    ["action.discord.add-reaction", { channelId: "123456789012345678", messageId: "123456789012345679", emoji: "👍" }],
    ["action.gmail.get-message", { messageId: "message-1" }],
    ["action.gmail.read", { mailbox: "inbox" }],
    ["action.gmail.send", { to: "a@example.test", subject: "Example", text: "Hello" }],
    ["action.gmail.reply", { to: "a@example.test", messageId: "message-1", text: "Hello" }],
    ["action.gmail.create-draft", { to: "a@example.test", subject: "Example", text: "Hello" }],
    ["action.gmail.update-draft", { to: "a@example.test", draftId: "draft-1", subject: "Example", text: "Hello" }],
    ["action.gmail.modify-label", { messageId: "message-1", labelId: "Label_1", labelAction: "add" }],
    ["action.notion.query-data-source", { dataSourceId: "01234567-89ab-cdef-0123-456789abcdef" }],
    ["action.notion.search-pages", { query: "Example" }],
    ["action.notion.list-children", { blockId: "01234567-89ab-cdef-0123-456789abcdef" }],
    ["action.notion.retrieve-property", { pageId: "01234567-89ab-cdef-0123-456789abcdef", propertyId: "title" }],
    ["action.notion.create-page", { parentPageId: "01234567-89ab-cdef-0123-456789abcdef", title: "Example" }],
    ["action.notion.update-title", { pageId: "01234567-89ab-cdef-0123-456789abcdef", title: "Example" }],
    ["action.google-calendar.create-event", { calendarId: "primary", summary: "Example", start: "2030-01-01T09:00:00Z", end: "2030-01-01T10:00:00Z" }],
    ["action.google-calendar.list-events", { calendarId: "primary" }],
    ["action.google-calendar.get-event", { calendarId: "primary", eventId: "event-1" }],
    ["action.google-calendar.update-event", { calendarId: "primary", eventId: "event-1", summary: "Updated" }],
    ["action.google-calendar.delete-event", { calendarId: "primary", eventId: "event-1" }],
    ["action.google-calendar.availability", { calendarId: "primary", start: "2030-01-01T09:00:00Z", end: "2030-01-01T10:00:00Z" }],
    ["action.steam", { operation: "profile" }],
    ["action.steam.account-snapshot", {}],
    ["action.google-sheets", { operation: "read", spreadsheetId: "mock-spreadsheet", range: "Sheet1!A1:B2" }],
    ["action.sentry.list-issues", { organization: "example", project: "project" }],
    ["action.vercel.list-deployments", { team: "personal", project: "prj_example" }],
    ["action.supabase.insert-row", { table: "items", fields: [{ column: "name", type: "text", value: "Sample" }] }],
    ["action.postgres.insert-row", { schema: "public", table: "items", fields: [{ column: "name", type: "text", value: "Sample" }] }],
    ["action.postgres.upsert-row", { schema: "public", table: "items", fields: [{ column: "id", type: "number", value: "1" }, { column: "name", type: "text", value: "Sample" }], conflictColumn: "id" }],
    ["action.riot-lol", { operation: "accountByRiotId", platform: "vn2", gameName: "Test Player", tagLine: "VN2" }],
    ["action.riot-tft", { operation: "accountByRiotId", platform: "vn2", gameName: "Test Player", tagLine: "VN2" }],
  ] as const;
  assert.equal(new Set(cases.map(([type]) => type)).size, cases.length, "use one fixture per registered action");
  assert.deepEqual(new Set(cases.map(([type]) => type)), new Set(registeredConnectorNodeTypes));
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls++; throw new Error("Mock must not call a provider"); };
  try {
    for (const [type, config] of cases) {
      const node = { id: "example", type, position: { x: 0, y: 0 }, config };
      const result = await executeNode(node, config, {}, "mock", "workspace", credentials, "execution");
      const metadata = getOperationMetadata(type);
      assert.ok(metadata && "knownFields" in metadata.output, type);
      assert.equal(metadata.mockBehavior, "provider-sample", type);
      for (const field of metadata.output.knownFields) {
        // Warnings are present only when the provider reports an ambiguous boundary.
        if (type === "action.trello.find-cards" && field === "paginationWarning") continue;
        assert.ok(Object.hasOwn(result.output, field), `${type} is missing ${field}`);
      }
    }
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("numeric inspector defaults match relational reads and Trello search requires an explicit page", async () => {
  const credentials = new Proxy({}, { get() { throw new Error("Mock must not read credentials"); } }) as never;
  for (const [type, config] of [
    ["action.postgres.select", { schema: "public", table: "items" }],
    ["action.supabase.select", { table: "items" }],
  ] as const) {
    const field = getSharedNodeConfigurationFields(type)?.find((candidate) => candidate.kind === "number" && candidate.key === "limit");
    assert.ok(field && field.kind === "number" && field.fallbackValue !== undefined, type);
    const result = await executeNode({ id: "node", type, position: { x: 0, y: 0 }, config }, config, {}, "mock", "workspace", credentials, "execution");
    assert.equal((result.output.page as { limit: number }).limit, field.fallbackValue, type);
  }
  const type = "action.trello.find-cards" as const;
  const page = getSharedNodeConfigurationFields(type)?.find((candidate) => candidate.kind === "number" && candidate.key === "page");
  assert.ok(page && page.kind === "number");
  assert.equal(page.fallbackValue, undefined);
  const config = { boardId: "aaaaaaaaaaaaaaaaaaaaaaaa", query: "sample", searchPagination: "pages" };
  await assert.rejects(executeNode({ id: "node", type, position: { x: 0, y: 0 }, config }, config, {}, "mock", "workspace", credentials, "execution"), (error: unknown) => error instanceof NodeFailure && error.code === "INVALID_INPUT");
});

test("calendar metadata describes the actual synthetic continuation and stable start time", async () => {
  const metadata = getOperationMetadata("action.google-calendar.list-events");
  assert.ok(metadata && metadata.pagination.kind === "continuation");
  const pagination = metadata.pagination;
  const first = await listCalendarEvents("synthetic-token", "primary", 2, async () => Response.json({ items: [], nextPageToken: "synthetic-next" }), new Date("2030-01-01T00:00:00Z"));
  const result = first as Record<string, unknown>;
  assert.equal(result[pagination.next], "synthetic-next");
  assert.equal(result[pagination.hasMore!], true);
  const config = { [pagination.input]: result[pagination.next], [pagination.preserve![0]!]: result[pagination.preserve![0]!] };
  const continued = await executeGoogleCalendar(config, "mock", "workspace", {} as never);
  assert.equal(continued.output.timeMin, result.timeMin);
  await assert.rejects(executeGoogleCalendar({ [pagination.input]: result[pagination.next] }, "mock", "workspace", {} as never));
  if ("knownFields" in metadata.output) for (const key of metadata.output.knownFields) assert.ok(key in continued.output, key);
});

test("Notion search exposes an input cursor and the advertised output fields", async () => {
  const metadata = getOperationMetadata("action.notion.search-pages");
  assert.ok(metadata && metadata.pagination.kind === "continuation");
  assert.equal(metadata.pagination.input, "cursor");
  const result = await executeNotionSearch({}, "mock", "workspace", { readForExecution: () => { throw new Error("mock must not read credentials"); } } as never);
  assert.ok(metadata.pagination.next in result.output);
  assert.ok(metadata.pagination.hasMore! in result.output);
  if ("knownFields" in metadata.output) for (const key of metadata.output.knownFields) assert.ok(key in result.output, key);
});

test("relational offset metadata matches output without claiming a next page", async () => {
  for (const [type, selection, preserve] of [
    ["action.postgres.select", { schema: "public", orderBy: "id", orderDirection: "asc" }, ["credentialId", "schema", "table", "limit", "columns", "conditions", "orderBy", "orderDirection"]],
    ["action.supabase.select", { order: [{ column: "id", direction: "asc" }] }, ["credentialId", "table", "limit", "columns", "filters", "order", "rejectUnsafeNumbers"]],
  ] as const) {
    const metadata = getOperationMetadata(type);
    assert.ok(metadata && metadata.pagination.kind === "offset");
    assert.deepEqual(metadata.pagination.preserve, preserve);
    const config = { table: "items", limit: 5, [metadata.pagination.input]: 5, ...selection };
    const node = { id: "read", type, position: { x: 0, y: 0 }, config };
    const result = await executeNode(node, config, {}, "mock", "workspace", {} as never, "execution");
    assert.deepEqual(result.output[metadata.pagination.page], { limit: 5, offset: 5, completeness: "unknown" });
    if ("knownFields" in metadata.output) for (const key of metadata.output.knownFields) assert.ok(key in result.output, key);
    assert.ok(!("hasMore" in result.output));
    assert.ok(!("nextOffset" in result.output));
  }
});

test("AI metadata describes outputs common to plain and structured mock runs", async () => {
  const schema = { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false };
  for (const type of ["action.openai", "action.gemini"] as const) for (const structured of [false, true]) {
    const metadata = getOperationMetadata(type);
    assert.ok(metadata && "knownFields" in metadata.output);
    assert.deepEqual(metadata.output.knownFields, ["text", "model", "finishReason"]);
    const config = { model: "example", prompt: "Hello", ...(structured ? { outputSchema: schema } : {}) };
    const node = { id: "ai", type, position: { x: 0, y: 0 }, config };
    const result = await executeNode(node, config, {}, "mock", "workspace", {} as never, "execution");
    for (const field of metadata.output.knownFields) assert.ok(field in result.output, `${type} ${field}`);
    assert.equal("json" in result.output, structured);
    assert.ok(!("usage" in result.output));
  }
});

test("continuation metadata identifies the connection and query context that must stay consistent", () => {
  for (const [type, expected] of [
    ["action.notion.search-pages", ["credentialId", "query", "pageSize", "collectPages"]],
    ["action.notion.list-children", ["credentialId", "blockId", "pageSize"]],
    ["action.notion.retrieve-property", ["credentialId", "pageId", "propertyId", "pageSize"]],
    ["action.trello.list-cards", ["credentialId", "boardId", "filter", "limit"]],
    ["action.github.list-issues", ["credentialId", "repository", "state", "pageSize"]],
    ["action.github.list-pull-requests", ["credentialId", "repository", "state", "pageSize"]],
    ["action.sentry.list-issues", ["credentialId", "organization", "project", "status", "limit"]],
    ["action.vercel.list-deployments", ["credentialId", "team", "project", "limit"]],
  ] as const) {
    const metadata = getOperationMetadata(type);
    assert.ok(metadata && metadata.pagination.kind === "continuation", type);
    assert.deepEqual(metadata.pagination.preserve, expected, type);
  }
});

test("Drive advertises pagination only for list and search, matching the dispatcher", async () => {
  const metadata = getOperationMetadata("action.google-drive");
  assert.ok(metadata && metadata.pagination.kind === "conditional");
  const pagination = metadata.pagination;
  assert.equal(pagination.selector, "operation");
  assert.equal(pagination.fallback, "list");
  assert.deepEqual(pagination.cases[0]?.values, ["list", "search"]);
  const continuation = pagination.cases[0]!.pagination;
  assert.equal(continuation.input, "pageToken");
  assert.ok(continuation.preserve?.includes("collectPages"));
  assert.equal(continuation.next, "nextPageToken");
  for (const operation of ["list", "search", "uploadText", "downloadText"]) {
    const config = { operation, pageToken: "synthetic-page", name: "example.txt", fileId: "example-file" };
    const node = { id: "drive", type: "action.google-drive" as const, position: { x: 0, y: 0 }, config };
    const result = await executeNode(node, config, {}, "mock", "workspace", {} as never, "execution");
    assert.equal(continuation.next in result.output, operation === "list" || operation === "search", operation);
  }
  const config = {};
  const node = { id: "drive", type: "action.google-drive" as const, position: { x: 0, y: 0 }, config };
  const result = await executeNode(node, config, {}, "mock", "workspace", {} as never, "execution");
  assert.equal(result.output.operation, pagination.fallback);
  assert.ok(continuation.next in result.output);
  await assert.rejects(executeNode({ ...node, config: { operation: "unknown" } }, { operation: "unknown" }, {}, "mock", "workspace", {} as never, "execution"), (error: unknown) => error instanceof NodeFailure && error.code === "INVALID_INPUT");
  await assert.rejects(executeNode({ ...node, config: { operation: "list", collectPages: "yes" } }, { operation: "list", collectPages: "yes" }, {}, "mock", "workspace", {} as never, "execution"), (error: unknown) => error instanceof NodeFailure && error.code === "INVALID_INPUT");
});
