import type * as ast from '../ast.ts';
import type { SourceComment } from '../lexer/token.ts';

interface Anchor extends SourceComment {
  first: number;
  last: number;
  lineEnd: boolean;
}

interface CommentLines {
  before: string[];
  inline: string[];
  after: string[];
}

export interface GeneratedJs {
  code: string;
  comments?: ReadonlyMap<number, CommentLines>;
}

/** Records where statements land without adding any lines to the generator's size estimates. */
export class CommentAnchors {
  private readonly prefix: string;
  private readonly source: string;
  private next = 0;

  constructor(source: string) {
    this.source = source;

    let prefix = '\uE010';

    while (source.includes(prefix)) prefix += '\uE010';
    this.prefix = prefix;
  }

  mark(node: ast.NodeBase, lines: string[], first: number): void {
    // Reactive updates use standalone markers that may be removed or expanded. Place the
    // anchor on the generated statement itself, where it survives that substitution.
    let last = lines.length - 1;

    while (last >= first && /^\s*[\uE000\uE004]/.test(lines[last]!)) last--;
    if (last < first || node.start === node.end) return;

    const head = lines[first]!;
    const end = head.indexOf('\n');
    const id = this.next++;
    const marker = `${this.prefix}${id}:${node.start}:${node.end}\uE011`;

    lines[first] = end === -1 ? head + marker : head.slice(0, end) + marker + head.slice(end);
    lines[last] += `${this.prefix}${id}\uE011`;
  }

  resolve(code: string, comments: readonly SourceComment[], firstStatement: number): GeneratedJs {
    const marked = code.split('\n');
    const starts = new Map<number, Omit<Anchor, 'last' | 'lineEnd'>>();
    const anchors: Anchor[] = [];
    const positions = new Set<string>();
    const marker = new RegExp(`${this.prefix}([0-9]+)(?::([0-9]+):([0-9]+))?\uE011`, 'g');
    const lines = marked.map((line, index) =>
      line.replace(
        marker,
        (match, id: string, start: string | undefined, end: string, offset: number) => {
          if (start === undefined) {
            const anchor = starts.get(Number(id));

            if (!anchor) return '';

            const key = `${anchor.start}:${anchor.end}`;

            if (positions.has(key)) return '';
            positions.add(key);

            const suffix = line.slice(offset + match.length).replace(marker, '');

            anchors.push({ ...anchor, last: index, lineEnd: suffix.trim() === '' });
          } else {
            starts.set(Number(id), { start: Number(start), end: Number(end), first: index });
          }

          return '';
        },
      ),
    );

    return {
      code: lines.join('\n'),
      comments: this.place(comments, lines, anchors, firstStatement),
    };
  }

  private place(
    comments: readonly SourceComment[],
    lines: readonly string[],
    anchors: Anchor[],
    firstStatement: number,
  ): ReadonlyMap<number, CommentLines> {
    const placements = new Map<number, CommentLines>();
    const before = anchors.toSorted((a, b) => a.start - b.start || b.end - a.end);
    const after = anchors.toSorted((a, b) => a.end - b.end || b.start - a.start);
    const active = new Set<Anchor>();
    let start = 0;
    let end = 0;

    for (const comment of comments) {
      while (before[start] && before[start]!.start < comment.end) active.add(before[start++]!);
      while (after[end] && after[end]!.end <= comment.start) active.delete(after[end++]!);

      let owner: Anchor | undefined;

      for (const anchor of active) {
        if (!owner || anchor.end - anchor.start < owner.end - owner.start) owner = anchor;
      }

      const prev = after[end - 1];
      const next = before[start];
      let line: number;
      let placement: keyof CommentLines = 'before';

      if (comment.end <= firstStatement) {
        line = 0;
      } else if (prev && /^[\t ;]*$/.test(this.source.slice(prev.end, comment.start))) {
        line = prev.lineEnd ? prev.last : prev.first;
        if (prev.lineEnd) {
          placement = /\n/.test(this.source.slice(comment.start, comment.end)) ? 'after' : 'inline';
        }
      } else if (next && (!owner || next.end <= owner.end)) {
        line = next.first;
      } else if (owner && prev && prev.start >= owner.start && prev.lineEnd) {
        line = prev.last;
        placement = 'after';
      } else {
        line = owner?.first ?? lines.length - 1;
      }

      const entries = placements.get(line) ?? { before: [], inline: [], after: [] };
      const indent = /^[ \t]*/.exec(lines[line]!)![0];

      entries[placement].push(...this.render(comment, placement === 'inline' ? '' : indent));
      placements.set(line, entries);
    }

    return placements;
  }

  private render({ start, end }: SourceComment, indent: string): string[] {
    const raw = this.source.slice(start, end).replace(/\r\n/g, '\n');
    // The generated module has its own source map. Rook line comments can also contain characters
    // that end a JS line comment, so quote those before emitting the text.
    const text = raw.replace(/^(\/\*|\/\/)([#@])(?=\s*source(?:Mapping)?URL\s*=)/, '$1 $2');
    const comment = text.startsWith('//')
      ? text
          .replace(/\r$/, '')
          .replace(
            /[\r\u2028\u2029]/g,
            (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
          )
      : text.replace(/[\r\u2028\u2029]/g, '\n');
    const sourceLine = this.source.lastIndexOf('\n', start - 1) + 1;
    const sourceIndent = /^[ \t]*/.exec(this.source.slice(sourceLine, start))![0];

    return comment.split('\n').map((line, i) => {
      const content =
        i > 0 && line.startsWith(sourceIndent) ? line.slice(sourceIndent.length) : line;

      return content === '' ? '' : indent + content;
    });
  }
}

/** The worker keeps the file header and the comments of the declarations it actually copies. */
export function workerComments(
  comments: readonly SourceComment[],
  program: ast.Program,
  worker: ast.Program,
  source: string,
): readonly SourceComment[] {
  const copied = new Set(worker.body.map((statement) => statement.start));
  const workerBody = worker.body.toSorted((a, b) => a.start - b.start);
  let next = 0;
  let workerNext = 0;
  let workerEnd = 0;

  return comments.filter((comment) => {
    while (program.body[next] && program.body[next]!.end <= comment.start) next++;
    // A lifted function or parallel loop may copy only a part of a declaration.
    while (workerBody[workerNext] && workerBody[workerNext]!.start <= comment.start) {
      workerEnd = Math.max(workerEnd, workerBody[workerNext++]!.end);
    }

    if (comment.end <= workerEnd) return true;

    const previous = program.body[next - 1];
    const trailing = previous && /^[\t ;]*$/.test(source.slice(previous.end, comment.start));
    const owner = trailing ? previous : program.body[next];

    return comment.end <= (program.body[0]?.start ?? 0) || (owner && copied.has(owner.start));
  });
}
