/**
 * ボットがよく漁る設定ファイルの偽物。どれも本物の鍵ではない。
 * 偽の管理画面にログインしたふりをさせる合言葉（yaju / 114514 など）を、わざと漏らしておく。
 */

/** 漏れた .env のふり。 */
export const FAKE_ENV = `APP_ENV=production
APP_DEBUG=false
APP_URL=http://localhost

DB_CONNECTION=mysql
DB_HOST=127.0.0.1
DB_PORT=3306
DB_DATABASE=wordpress
DB_USERNAME=yaju
DB_PASSWORD=114514

# 管理画面も同じ（あとで変える）
WP_ADMIN_USER=yaju
WP_ADMIN_PASSWORD=114514
`;

/** 消し忘れた wp-config.php のバックアップのふり。 */
export const FAKE_WP_CONFIG = `<?php
/**
 * WordPress の基本設定
 *
 * このファイルのバックアップは、あとで消す（消すとは言ってない）
 */

// ** データベース設定 ** //
define( 'DB_NAME', 'wordpress' );
define( 'DB_USER', 'yaju' );
define( 'DB_PASSWORD', '1919810' );
define( 'DB_HOST', 'localhost' );
define( 'DB_CHARSET', 'utf8mb4' );

$table_prefix = 'wp_';

define( 'WP_DEBUG', false );

if ( ! defined( 'ABSPATH' ) ) {
	define( 'ABSPATH', __DIR__ . '/' );
}

require_once ABSPATH . 'wp-settings.php';
`;
