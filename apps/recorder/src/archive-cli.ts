/**
 * 古い記録の引っ越しを、コマンドとして動かす入口。サーバーの yajutei-archive（server/setup.sh）が、記録係の箱の中で呼ぶ:
 *   node src/archive-cli.ts plan | export <番号> <写す先> | delete <番号> <件数>
 */
import { DatabaseSync } from "node:sqlite";
import { runArchiveCli } from "./archive.ts";

runArchiveCli(process.argv.slice(2), process.env, (file) => new DatabaseSync(file), console.log);
