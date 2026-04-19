import { getStoredToken } from './auth';

export interface AgentMessage { role: 'user' | 'assistant'; content: string; }

export interface AgentToolDef {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  handler: (input: any) => Promise<any>;
}

export interface AgentSession {
  run(messages: AgentMessage[], tools: AgentToolDef[]): Promise<string>;
}

/**
 * Primary transport: Claude Agent SDK with OAuth token, wired in Task 11.
 * Phase 1a stub — downstream code that needs a session in tests uses FakeAgentSession.
 */
export class ClaudeAgentSession implements AgentSession {
  constructor(private token: string) {}

  async run(_messages: AgentMessage[], _tools: AgentToolDef[]): Promise<string> {
    throw new Error('Not implemented — replace with actual SDK call in Task 11.');
  }
}

export class FakeAgentSession implements AgentSession {
  constructor(private scripted: string) {}
  async run(_messages: AgentMessage[], _tools: AgentToolDef[]): Promise<string> {
    return this.scripted;
  }
}

export async function createSession(): Promise<AgentSession> {
  const token = await getStoredToken();
  if (!token) throw new Error('Not authenticated. Run OAuth flow first.');
  return new ClaudeAgentSession(token);
}
