/**
 * A question's message: paragraphs with an empty line between them, each of
 * lines, those with nothing to say left out. A path is a line of its own, so
 * that the sentences read without it. A client shows the message with its
 * lines as they are, or as one text, so each line reads alone.
 */
export const paragraphs = (...parts: readonly (readonly (string | false)[])[]): string =>
  parts
    .map((lines) => lines.filter(Boolean).join("\n"))
    .filter(Boolean)
    .join("\n\n");
