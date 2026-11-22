"use client";

// The model answers in Markdown and consistently uses four constructs:
// **bold**, `inline code`, "- " bullets, and "## " headings. Rendered as plain
// text those show up as literal asterisks, backticks and hashes, which makes
// the primary output look broken. A full Markdown library would be overkill.
//
// Headings matter beyond chat: a generated README is almost entirely headings,
// and without them the whole document renders as one undifferentiated wall.
//
// Builds React elements rather than setting innerHTML, so model output can
// never inject markup.

function renderInline(text, keyPrefix) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);

  return parts.filter(Boolean).map((part, index) => {
    const key = `${keyPrefix}-${index}`;

    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      // The model nests these: **`src/app/auth.ts`** - bold wrapping code.
      // Recursing handles the inner backticks instead of showing them
      // literally. Depth is capped at 1 because the bold pattern excludes
      // asterisks, so the inner text cannot contain another bold span.
      return (
        <strong key={key} className="font-semibold text-slate-900 dark:text-slate-50">
          {renderInline(part.slice(2, -2), `${key}-b`)}
        </strong>
      );
    }

    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={key}
          className="rounded bg-slate-100 dark:bg-white/10 px-1.5 py-0.5 font-mono text-[0.85em] text-indigo-700 dark:text-indigo-300"
        >
          {part.slice(1, -1)}
        </code>
      );
    }

    return <span key={key}>{part}</span>;
  });
}

/**
 * Split the answer into prose lines and fenced code blocks.
 *
 * Fences matter: answers about code routinely include ```typescript blocks,
 * and without this they render as literal backticks with the code squashed
 * into unformatted prose - losing the indentation that makes it readable.
 */
function parseBlocks(text) {
  const blocks = [];
  let prose = [];
  let code = null;

  for (const line of (text || "").split("\n")) {
    const fence = line.trim().match(/^```+\s*(\w+)?\s*$/);

    if (fence) {
      if (code === null) {
        // Opening fence: flush the prose collected so far.
        if (prose.length) blocks.push({ type: "prose", lines: prose });
        prose = [];
        code = { type: "code", language: fence[1] || "", lines: [] };
      } else {
        blocks.push(code);
        code = null;
      }
      continue;
    }

    if (code) code.lines.push(line);
    else prose.push(line);
  }

  // An unterminated fence still renders as code - the model ran out of tokens
  // mid-block, and showing it as prose would mangle the indentation.
  if (code) blocks.push(code);
  if (prose.length) blocks.push({ type: "prose", lines: prose });

  return blocks;
}

// Tailwind's preflight strips heading sizes, so each level is set explicitly.
// Level 1 only ever appears in a generated file - the chat answers in ##.
const HEADING_STYLES = {
  1: "mt-5 mb-2 text-xl font-bold text-slate-900 dark:text-slate-50",
  2: "mt-5 mb-1.5 text-base font-bold text-slate-900 dark:text-slate-50",
  3: "mt-4 mb-1 text-sm font-semibold text-slate-800 dark:text-slate-100",
};

/**
 * A GitHub-flavoured table: a header row, a `|---|---|` separator, then body
 * rows. Generated READMEs use these for script and option listings, and
 * rendered as plain lines they come out as a wall of pipe characters.
 */
function takeTable(lines, start) {
  const isRow = (line) => /^\s*\|.*\|\s*$/.test(line || "");
  const isDivider = (line) => /^\s*\|[\s:|-]+\|\s*$/.test(line || "");

  if (!isRow(lines[start]) || !isDivider(lines[start + 1])) return null;

  const cells = (line) =>
    line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

  const header = cells(lines[start]);
  const rows = [];
  let i = start + 2;
  while (i < lines.length && isRow(lines[i]) && !isDivider(lines[i])) {
    rows.push(cells(lines[i]));
    i += 1;
  }
  return { header, rows, next: i };
}

function Table({ header, rows, keyBase }) {
  return (
    <div className="scroll-thin my-3 overflow-x-auto rounded-lg ring-1 ring-slate-200 dark:ring-white/10">
      <table className="w-full border-collapse text-xs">
        <thead>
          <tr className="bg-slate-50 dark:bg-white/5">
            {header.map((cell, index) => (
              <th
                key={index}
                className="border-b border-slate-200 px-3 py-2 text-left font-semibold text-slate-700 dark:border-white/10 dark:text-slate-200"
              >
                {renderInline(cell, `${keyBase}-h-${index}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {/* Pad short rows: a ragged table would otherwise lose columns. */}
              {header.map((_, cellIndex) => (
                <td
                  key={cellIndex}
                  className="border-b border-slate-100 px-3 py-2 align-top text-slate-600 last:border-0 dark:border-white/5 dark:text-slate-300"
                >
                  {renderInline(row[cellIndex] ?? "", `${keyBase}-${rowIndex}-${cellIndex}`)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Prose({ lines, keyBase }) {
  const out = [];

  for (let index = 0; index < lines.length; index += 1) {
    const table = takeTable(lines, index);
    if (table) {
      out.push(
        <Table
          key={`${keyBase}-t-${index}`}
          header={table.header}
          rows={table.rows}
          keyBase={`${keyBase}-t-${index}`}
        />
      );
      index = table.next - 1;
      continue;
    }
    out.push(renderProseLine(lines[index], `${keyBase}-${index}`));
  }

  return out;
}

/** One prose line: blank spacer, rule, heading, bullet, or paragraph. */
function renderProseLine(line, key) {
  const trimmed = (line || "").trim();
  if (!trimmed) return <div key={key} className="h-1.5" />;

  // A horizontal rule, which READMEs use between sections.
  if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
    return <hr key={key} className="my-4 border-slate-200 dark:border-white/10" />;
  }

  const heading = trimmed.match(/^(#{1,6})\s+(.*)$/);
  if (heading) {
    // Levels past 3 are rare and read fine at level 3's size.
    const level = Math.min(heading[1].length, 3);
    const Tag = `h${level}`;
    return (
      <Tag key={key} className={HEADING_STYLES[level]}>
        {renderInline(heading[2], key)}
      </Tag>
    );
  }

  const bullet = trimmed.match(/^(?:[-*]|\d+\.)\s+(.*)$/);
  if (bullet) {
    return (
      <div key={key} className="flex gap-2 pl-1">
        <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-slate-300" />
        <span className="min-w-0">{renderInline(bullet[1], key)}</span>
      </div>
    );
  }

  return <p key={key}>{renderInline(trimmed, key)}</p>;
}

export default function AnswerText({ text }) {
  const blocks = parseBlocks(text);

  return (
    <div className="space-y-1.5 text-sm leading-relaxed text-slate-700 dark:text-slate-200">
      {blocks.map((block, index) =>
        block.type === "code" ? (
          <pre
            key={index}
            className="scroll-thin my-2.5 overflow-x-auto rounded-lg bg-slate-50 dark:bg-white/5 p-3 text-xs leading-relaxed ring-1 ring-slate-200 dark:ring-white/10"
          >
            <code className="font-mono text-slate-800 dark:text-slate-100">
              {/* Trailing blank lines are noise; leading indentation is not. */}
              {block.lines.join("\n").replace(/\s+$/, "")}
            </code>
          </pre>
        ) : (
          <Prose key={index} lines={block.lines} keyBase={index} />
        )
      )}
    </div>
  );
}
