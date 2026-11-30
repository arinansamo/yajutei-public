/**
 * ログイン画面の見た目。本物の WordPress のログイン画面（灰色の背景、白い箱、青いボタン）に似せて書いた CSS。
 * 本物の CSS を写したものではない。
 */
import { COLORS } from "./colors.ts";
export const LOGIN_CSS = `body.login{background:${COLORS.white};min-width:0;color:${COLORS.purple};font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",sans-serif;font-size:13px;line-height:1.4;margin:0}
#login{width:320px;padding:5% 0 0;margin:auto}
.login h1 a{display:block;width:84px;height:84px;margin:0 auto 25px;background:${COLORS.brown};border-radius:50%;text-indent:-9999px;overflow:hidden}
.login form{margin-top:20px;padding:26px 24px 34px;background:${COLORS.green};border:1px solid ${COLORS.purple};box-shadow:0 1px 3px rgba(0,0,0,.04)}
.login label{display:block;font-size:14px;line-height:1.5;margin-bottom:3px}
.login form .input,.login input[type=text],.login input[type=password]{width:100%;box-sizing:border-box;font-size:24px;line-height:1.33;padding:0 8px;min-height:40px;margin:0 6px 16px 0;border:1px solid ${COLORS.purple};border-radius:4px;background:#fff}
.login .forgetmenot{float:left;margin-bottom:0}
.login .forgetmenot label{display:inline;font-size:12px}
.login .submit{text-align:right;padding:0;margin:0}
.button-primary{background:${COLORS.purple};border:1px solid ${COLORS.purple};color:${COLORS.white};border-radius:3px;font-size:14px;min-height:32px;padding:0 12px;cursor:pointer}
.button-primary:hover{background:${COLORS.brown};border-color:${COLORS.brown};color:#fff}
.login .message,#login_error{margin-left:0;padding:12px;margin-bottom:20px;background:#fff;border-left:4px solid ${COLORS.green};box-shadow:0 1px 1px rgba(0,0,0,.04);word-wrap:break-word}
#login_error{border-left-color:${COLORS.brown}}
.login #nav,.login #backtoblog{font-size:13px;padding:0 24px;margin:24px 0 0}
.login #nav a,.login #backtoblog a{color:${COLORS.purple};text-decoration:none}
.captcha{margin-bottom:16px}
.captcha img{display:block;margin:8px 0;border:1px solid ${COLORS.purple}}
.captcha-tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;margin:8px 0}
.captcha-tile{border:1px solid ${COLORS.purple};padding:16px 4px;text-align:center;font-size:12px;background:${COLORS.white}}
`;
