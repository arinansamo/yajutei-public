/**
 * ログイン画面の見た目。本物の WordPress のログイン画面（灰色の背景、白い箱、青いボタン）に似せて書いた CSS。
 * 本物の CSS を写したものではない。
 */
export const LOGIN_CSS = `body.login{background:#f0f0f1;min-width:0;color:#3c434a;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",sans-serif;font-size:13px;line-height:1.4;margin:0}
#login{width:320px;padding:5% 0 0;margin:auto}
.login h1 a{display:block;width:84px;height:84px;margin:0 auto 25px;background:#2271b1;border-radius:50%;text-indent:-9999px;overflow:hidden}
.login form{margin-top:20px;padding:26px 24px 34px;background:#fff;border:1px solid #c3c4c7;box-shadow:0 1px 3px rgba(0,0,0,.04)}
.login label{display:block;font-size:14px;line-height:1.5;margin-bottom:3px}
.login form .input,.login input[type=text],.login input[type=password]{width:100%;box-sizing:border-box;font-size:24px;line-height:1.33;padding:0 8px;min-height:40px;margin:0 6px 16px 0;border:1px solid #8c8f94;border-radius:4px;background:#fff}
.login .forgetmenot{float:left;margin-bottom:0}
.login .forgetmenot label{display:inline;font-size:12px}
.login .submit{text-align:right;padding:0;margin:0}
.button-primary{background:#2271b1;border:1px solid #2271b1;color:#fff;border-radius:3px;font-size:14px;min-height:32px;padding:0 12px;cursor:pointer}
.button-primary:hover{background:#135e96;border-color:#135e96}
.login .message,#login_error{margin-left:0;padding:12px;margin-bottom:20px;background:#fff;border-left:4px solid #72aee6;box-shadow:0 1px 1px rgba(0,0,0,.04);word-wrap:break-word}
#login_error{border-left-color:#d63638}
.login #nav,.login #backtoblog{font-size:13px;padding:0 24px;margin:24px 0 0}
.login #nav a,.login #backtoblog a{color:#50575e;text-decoration:none}
.captcha{margin-bottom:16px}
.captcha img{display:block;margin:8px 0;border:1px solid #c3c4c7}
.captcha-tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;margin:8px 0}
.captcha-tile{border:1px solid #c3c4c7;padding:16px 4px;text-align:center;font-size:12px;background:#f6f7f7}
`;
