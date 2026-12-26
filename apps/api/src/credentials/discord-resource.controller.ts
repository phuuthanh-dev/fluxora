import { BadRequestException, Controller, Get, Inject, Param, Query, Req, UseGuards } from "@nestjs/common";
import { CredentialProvider } from "@prisma/client";
import { AuthenticationGuard } from "../auth/authentication.guard";
import type { AuthenticatedRequest } from "../auth/authenticated-request";
import { listDiscordChannels, listDiscordGuilds } from "../execution/discord-bot-resources";
import { NodeFailure } from "../execution/node-failure";
import { CredentialService } from "./credential.service";

@Controller("workspaces/:workspaceId/credentials/:credentialId/discord")
@UseGuards(AuthenticationGuard)
export class DiscordResourceController {
  protected readonly listGuilds = listDiscordGuilds;
  protected readonly listChannels = listDiscordChannels;
  constructor(@Inject(CredentialService) private readonly credentials: CredentialService) {}

  @Get("servers")
  async servers(@Param("workspaceId") workspaceId: string, @Param("credentialId") credentialId: string, @Req() request: AuthenticatedRequest, @Query("cursor") cursor?: string) {
    const credential = await this.read(workspaceId, credentialId, request);
    try { return await this.listGuilds(credential.botToken, cursor); }
    catch (error) { if (error instanceof NodeFailure) throw new BadRequestException({ code: error.code, message: error.message }); throw error; }
  }

  @Get("channels")
  async channels(@Param("workspaceId") workspaceId: string, @Param("credentialId") credentialId: string, @Req() request: AuthenticatedRequest, @Query("server") server = "", @Query("query") query = "") {
    const credential = await this.read(workspaceId, credentialId, request);
    try { return await this.listChannels(credential.botToken, server, query); }
    catch (error) { if (error instanceof NodeFailure) throw new BadRequestException({ code: error.code, message: error.message }); throw error; }
  }

  private async read(workspaceId: string, credentialId: string, request: AuthenticatedRequest) {
    if (!request.currentUser) throw new Error("Authentication guard did not attach a user.");
    await this.credentials.requireOwner(workspaceId, request.currentUser.id);
    return this.credentials.readForExecution(credentialId, workspaceId, CredentialProvider.DISCORD_BOT);
  }
}
