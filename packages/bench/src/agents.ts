// Agent adapters: how to start each agent on one task, and how to read its event stream. Both agents run models on
// Volcengine Ark; the API key comes from ARK_API_KEY in the environment and is never passed on a command line.

/** What an episode's transcript says, independent of the agent. */
export interface Trace {
  /** The agent's final message. */
  answer: string;
  /** Shell commands the agent ran, in order. */
  commands: string[];
  turns: number;
  inputTokens: number;
  outputTokens: number;
  /**
   * Set when the episode ended because the model provider failed (a stalled stream, a refused connection after the
   * agent's own retries), not because of anything the agent decided. Such episodes are left out of comparisons.
   */
  providerError?: string;
}

/** An agent the bench can drive. */
export interface AgentAdapter {
  name: string;
  /** Default model. */
  model: string;
  /**
   * Executable and arguments for one task. `instructions` is appended to the agent's system prompt. A file ending in
   * .js is run with the current Node.
   */
  command(prompt: string, instructions: string, model: string, cwd: string): { file: string; args: string[] };
  /** Reads the agent's stdout (NDJSON events). */
  parse(stdout: string): Trace;
}

function lines(stdout: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.startsWith("{")) continue;
    try {
      out.push(JSON.parse(line) as Record<string, unknown>);
    } catch {
      // A partial line at a kill; ignore it.
    }
  }
  return out;
}

interface PiContent {
  type: string;
  text?: string;
}

/** pi (earendil-works/pi-coding-agent), print mode with JSON events. */
export const pi: AgentAdapter = {
  name: "pi",
  model: "glm-5.3-flash",
  command: (prompt, instructions, model) => ({
    file: process.env.PURE_BROWSER_BENCH_PI || "pi",
    args: [
      "-p",
      "--mode",
      "json",
      "--no-session",
      "--no-context-files",
      "--no-extensions",
      "--no-skills",
      "--no-prompt-templates",
      "--tools",
      "bash",
      "--provider",
      "volcengine-ark",
      "--model",
      model,
      "--append-system-prompt",
      instructions,
      "--",
      prompt,
    ],
  }),
  parse(stdout) {
    const trace: Trace = { answer: "", commands: [], turns: 0, inputTokens: 0, outputTokens: 0 };
    for (const event of lines(stdout)) {
      if (event.type === "tool_execution_start") {
        const args = event.args as { command?: string } | undefined;
        if (args?.command) trace.commands.push(args.command);
      } else if (event.type === "message_end") {
        const message = event.message as {
          role: string;
          content: PiContent[];
          usage?: { input: number; output: number; cacheRead: number };
          stopReason?: string;
          errorMessage?: string;
        };
        if (message.role !== "assistant") continue;
        // Only the last assistant message decides: pi retries failed calls itself, and a later success clears it.
        if (message.stopReason === "error") trace.providerError = message.errorMessage ?? "provider error";
        else delete trace.providerError;
        trace.turns++;
        trace.inputTokens += (message.usage?.input ?? 0) + (message.usage?.cacheRead ?? 0);
        trace.outputTokens += message.usage?.output ?? 0;
        const text = message.content
          .filter((part) => part.type === "text")
          .map((part) => part.text ?? "")
          .join("")
          .trim();
        if (text) trace.answer = text;
      }
    }
    return trace;
  },
};

/**
 * pure (pixelieee/pure-agent), one task with NDJSON events. Builds before 0.1.x had no way to add to the system
 * prompt, so the instructions go at the top of the task message unless PURE_BROWSER_BENCH_PURE_CHANNEL=system, which
 * uses
 * --append-system-prompt (newer builds). PURE_BROWSER_BENCH_PURE_FLAGS adds flags a build needs, space-separated.
 * PURE_BROWSER_BENCH_PURE_PROVIDER picks the provider (default ark): builds after pixelieee/pure-agent#186 have no ark
 * provider and reach Ark as openai-compatible.
 */
export const pure: AgentAdapter = {
  name: "pure",
  model: "deepseek-v4.1-flash",
  command: (prompt, instructions, model, cwd) => ({
    file: process.env.PURE_BROWSER_BENCH_PURE || "pure",
    args: [
      ...(process.env.PURE_BROWSER_BENCH_PURE_FLAGS ?? "").split(/\s+/).filter(Boolean),
      "-P",
      process.env.PURE_BROWSER_BENCH_PURE_PROVIDER || "ark",
      "-m",
      model,
      "--json",
      "-y",
      "-e",
      "low",
      "-t",
      "shell,read,ls",
      "-C",
      cwd,
      "--max-turns",
      "60",
      "--pass-env",
      "PURE_BROWSER_HOME,PURE_BROWSER_SESSION,PURE_BROWSER_BROWSER,PURE_BROWSER_ABLATE,PURE_BROWSER_ALLOW",
      ...(process.env.PURE_BROWSER_BENCH_PURE_CHANNEL === "system"
        ? ["--append-system-prompt", instructions, prompt]
        : [`${instructions}\n\nTask: ${prompt}`]),
    ],
  }),
  parse(stdout) {
    const trace: Trace = { answer: "", commands: [], turns: 0, inputTokens: 0, outputTokens: 0 };
    for (const record of lines(stdout)) {
      // pure ends with a top-level error record when the provider fails, and with a done event otherwise.
      if (record.type === "error" && typeof record.message === "string") trace.providerError = record.message;
      const event = record.event as
        | {
            type?: string;
            input?: { command?: string };
            result?: string;
            message?: { usage?: Record<string, number> };
          }
        | undefined;
      if (!event) continue;
      if (event.type === "tool_call" && event.input?.command) trace.commands.push(event.input.command);
      // Usage is counted per model response, so an episode that never reaches done (a provider failure, a
      // timeout) still has its cost; for one that does, the sums equal done's totals.
      if (event.type === "model_response") {
        const usage = event.message?.usage ?? {};
        trace.turns++;
        trace.inputTokens += (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
        trace.outputTokens += usage.output_tokens ?? 0;
      }
      if (event.type === "done") trace.answer = event.result ?? "";
    }
    return trace;
  },
};

/** Adapters by name. */
export const AGENTS: Record<string, AgentAdapter> = { pi, pure };
