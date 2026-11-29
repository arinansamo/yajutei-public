/** github-script が渡す口のうち、使う面だけを名指しした型（型パッケージは足さない）。 */
type Handles = {
  github: {
    rest: {
      issues: {
        listLabelsOnIssue: (args: object) => Promise<{ data: { name: string }[] }>;
        removeLabel: (args: object) => Promise<unknown>;
        addLabels: (args: object) => Promise<unknown>;
      };
    };
  };
  context: {
    repo: { owner: string; repo: string };
    issue: { number: number };
    payload: { comment: { body: string } };
  };
};

/**
 * コメントの箱 → ラベルの同期（＝人が箱をクリックしたとき）。
 * 管理対象の札の集合はコメント自身の行から導くので、雛形に札を足してもここは触らずに済む。
 * @param handles github-script が渡す口
 * @returns 何も返さない
 */
export default async function sync({ github, context }: Handles): Promise<void> {
  const marks = [...context.payload.comment.body.matchAll(/- \[([ xX])\] \*\*([^*]+)\*\*/g)];
  const managed = new Set(marks.map((mark) => mark[2]));
  const wanted = new Set(marks.filter((mark) => mark[1] !== " ").map((mark) => mark[2]));
  const issue_number = context.issue.number;
  const { data: current } = await github.rest.issues.listLabelsOnIssue({
    ...context.repo,
    issue_number,
  });
  for (const label of current) {
    if (managed.has(label.name) && !wanted.has(label.name)) {
      await github.rest.issues.removeLabel({ ...context.repo, issue_number, name: label.name });
    }
  }
  const toAdd = [...wanted].filter((name) => !current.some((label) => label.name === name));
  if (toAdd.length > 0) {
    await github.rest.issues.addLabels({ ...context.repo, issue_number, labels: toAdd });
  }
}
