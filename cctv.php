<?php
// CCTV 중계: 공개 폴더(public_html/cave)에 올립니다. /cctv/<경로> 요청을 내부 백엔드 /api/cctv/<경로> 로 넘깁니다.
// 비밀 파일은 읽지 않습니다. 로그인·비밀값은 모두 백엔드가 처리합니다. api.php 와 달리 쿠키(cave_cctv)와 Content-Type 을 전달합니다.
const BACKEND = 'http://127.0.0.1:8001/api/cctv/';

function fail($code, $msg) {
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode(['ok' => false, 'error' => $msg], JSON_UNESCAPED_UNICODE);
    exit;
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method !== 'GET' && $method !== 'POST') fail(405, '허용되지 않는 요청입니다');

$p = isset($_GET['__p']) && is_string($_GET['__p']) ? $_GET['__p'] : '';
if (strlen($p) > 200 || !preg_match('#^[A-Za-z0-9/_.\-]*$#', $p) || strpos($p, '..') !== false) fail(400, '잘못된 경로입니다');

$q = $_GET; unset($q['__p']);
$url = BACKEND . $p . ($q ? '?' . http_build_query($q) : '');

$headers = ['X-Forwarded-For: ' . ($_SERVER['REMOTE_ADDR'] ?? '')];
if (!empty($_COOKIE['cave_cctv']) && is_string($_COOKIE['cave_cctv']) && preg_match('/^[A-Za-z0-9_\-]{1,100}$/', $_COOKIE['cave_cctv'])) {
    $headers[] = 'Cookie: cave_cctv=' . $_COOKIE['cave_cctv'];
}

$ch = curl_init($url);
curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 25, CURLOPT_CONNECTTIMEOUT => 3, CURLOPT_FOLLOWLOCATION => false, CURLOPT_PROXY => '']);
if ($method === 'POST') {
    $body = file_get_contents('php://input', false, null, 0, 8193);
    if ($body === false || strlen($body) > 8192) fail(413, '요청이 너무 큽니다');
    $headers[] = 'Content-Type: ' . (isset($_SERVER['CONTENT_TYPE']) && preg_match('#^[\w/+.\-; =]{1,100}$#', $_SERVER['CONTENT_TYPE']) ? $_SERVER['CONTENT_TYPE'] : 'application/json');
    curl_setopt($ch, CURLOPT_POST, true);
    curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
}
curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);

$cookiePath = rtrim(dirname($_SERVER['SCRIPT_NAME']), '/') . '/cctv/';
$pass = [];   // 백엔드가 준 헤더 중 전달할 것만 모읍니다
curl_setopt($ch, CURLOPT_HEADERFUNCTION, function ($c, $line) use (&$pass, $cookiePath) {
    if (preg_match('#^(Content-Type|Cache-Control|Set-Cookie):\s*(.+?)\s*$#i', $line, $m) && (strcasecmp($m[1], 'Set-Cookie') !== 0 || stripos($m[2], 'cave_cctv=') === 0)) {
        // 공유 호스트라 쿠키 Path=/ 는 다른 사용자 페이지에도 전송됩니다 → 이 중계 경로(예: /~아이디/cave/cctv/)로 좁힘(삭제 쿠키도 동일)
        $v = preg_replace('#;\s*Path=/(?=\s*(;|$))#i', '; Path=' . $cookiePath, $m[2]);
        $pass[] = $m[1] . ': ' . (strcasecmp($m[1], 'Set-Cookie') === 0 ? $v : $m[2]);
    }
    return strlen($line);
});

$out = curl_exec($ch);
if ($out === false) fail(502, 'CCTV 서버에 연결하지 못했습니다');
$code = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);

http_response_code($code ?: 502);
foreach ($pass as $h) header($h, stripos($h, 'Set-Cookie:') !== 0);
echo $out;
