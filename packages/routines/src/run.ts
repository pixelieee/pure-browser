// What a run is given, and what it gives back.
import type { RequestEffect } from "@pure-browser/protocol";
import type { Browser, Page } from "@pure-browser/driver";
import type { ActionRecord, Records } from "./record.js";
import type { StepRun } from "./routine.js";
import type { Values } from "./slot.js";

/** What a caller says about one run. */
export interface ReplayOptions {
  values: Values;
  /** The page to begin in. Default: the current one. */
  page?: string;
  /** The step to begin with, from 1. */
  from: number;
  /** Numbers of steps that cannot be undone and that the user wants done in this run. */
  irreversible: readonly number[];
}

/** What the caller of a run may open and read. Each gives the address or the path to use, or throws NOT_ALLOWED. */
export interface Admit {
  url(address: string): string;
  file(path: string): Promise<string>;
}

/** What a run needs besides its plan. */
export interface ReplayContext {
  browser: Browser;
  records: Records;
  admit: Admit;
  signal?: AbortSignal;
  /** How long a step waits for its element to appear, in ms. Default 10 s. */
  patience?: number;
}

/** Why a run ended before its last step. */
export type Why = "irreversible" | "comment" | "user" | "page" | "dialog" | "not_found" | "failed" | "cancelled";

/** Where and why a run ended before its last step. */
export interface Stop {
  why: Why;
  /** From 1. */
  step: number;
  note: string;
  /** The steps that need the user's word, when it is that. */
  steps?: number[];
}

/** One step of a run. */
export interface Done {
  /** From 1. */
  step: number;
  /** Absent when the step was not needed. */
  record?: ActionRecord;
  /** What it sent that can change something. */
  writes: RequestEffect[];
  /** Pages that it opened. */
  opened: string[];
}

/** How a run went. */
export interface Replay {
  done: Done[];
  stop?: Stop;
  learned: StepRun[];
  /** Requests that can change something and came after the report of their step, which had not waited for them. */
  late: RequestEffect[];
  /** How often the page was read. */
  looks: number;
  ms: number;
  /** The page that the run was on at its end. */
  page?: Page;
}
