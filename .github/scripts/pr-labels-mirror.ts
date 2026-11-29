import { readFileSync } from "node:fs";

const MARKER = "<!-- pr-labels -->";

/** github-script が渡す口のうち、使う面だけを名指しした型（型パッケージは足さない）。 */
type Handles = {
  github: {
    rest: {
      issues: {
        listLabelsOnIssue: (args: object) => Promise<{ data: { name: string }[] }>;
        listComments: (args: object) => Promise<{ data: { id: number; body: string }[] }>;
        createComment: (args: object) => Promise<unknown>;
        updateComment: (args: object) => Promise<unknown>;
      };
    };
  };
  context: {
    repo: { owner: string; repo: string };
    issue: { number: number };
  };
};

/**
 * ラベル → コメントの箱の鏡。札コメントが無ければ作り、印がずれていれば書き直す（冪等）。
 * @param handles github-script が渡す口
 * @returns 何も返さない
 */
export default async function mirror({ github, context }: Handles): Promise<void> {
  const issue_number = context.issue.number;
  const { data: labels } = await github.rest.issues.listLabelsOnIssue({
    ...context.repo,
    issue_number,
  });
  const names = new Set(labels.map((label) => label.name));
  const template = readFileSync(".github/pr-labels-comment.md", "utf8");
  const body = template.replace(/- \[[ xX]\] \*\*([^*]+)\*\*/g, (line, name: string) =>
    line.replace(/\[[ xX]\]/, names.has(name) ? "[x]" : "[ ]"),
  );
  const { data: comments } = await github.rest.issues.listComments({
    ...context.repo,
    issue_number,
  });
  const mine = comments.find((comment) => comment.body.includes(MARKER));
  if (mine === undefined) {
    await github.rest.issues.createComment({ ...context.repo, issue_number, body });
  } else if (mine.body !== body) {
    await github.rest.issues.updateComment({ ...context.repo, comment_id: mine.id, body });
  }
}
