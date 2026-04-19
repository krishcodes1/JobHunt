import { runClaudeCli } from './cli-fallback';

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
 * Claude Agent session backed by the user's installed `claude` CLI.
 * Credits come from whatever subscription the CLI is authenticated under
 * (typically Claude Max). No per-app OAuth needed for Phase 1a.
 */
export class ClaudeAgentSession implements AgentSession {
  async run(messages: AgentMessage[], _tools: AgentToolDef[]): Promise<string> {
    // Phase 1a: no tools are called via the agent protocol.
    // tailor_resume delegates to tailorResume() directly; read_page is
    // orchestrator-driven. We only need a prompt-response channel.
    const prompt = messages.map(m => m.content).join('\n\n');
    return runClaudeCli(prompt);
  }
}

export class FakeAgentSession implements AgentSession {
  constructor(private scripted: string) {}
  async run(_messages: AgentMessage[], _tools: AgentToolDef[]): Promise<string> {
    return this.scripted;
  }
}

export async function createSession(): Promise<AgentSession> {
  return new ClaudeAgentSession();
}
