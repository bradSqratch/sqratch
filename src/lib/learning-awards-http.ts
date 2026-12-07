import { NextResponse } from "next/server";
import { LearningAwardError } from "@/lib/learning-awards";

const STATUS = { NOT_FOUND: 404, INVALID_INPUT: 400, CONFLICT: 409 } as const;

/** Turns a domain failure into the `{ error }` response; returns null for anything else so the route's own 500 applies. */
export function learningErrorResponse(error: unknown) {
  if (!(error instanceof LearningAwardError)) return null;
  return NextResponse.json({ error: error.message }, { status: STATUS[error.code] });
}
