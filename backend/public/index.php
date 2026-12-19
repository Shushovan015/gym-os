<?php
declare(strict_types=1);

require __DIR__ . '/../src/database.php';
require __DIR__ . '/../src/Auth.php';
require __DIR__ . '/../src/Attendance.php';
require __DIR__ . '/../src/Members.php';
require __DIR__ . '/../src/MemberPhotos.php';
require __DIR__ . '/../src/HistoricalDocuments.php';
require __DIR__ . '/../src/MembershipFees.php';
require __DIR__ . '/../src/MembershipFeeSchedule.php';
require __DIR__ . '/../src/MembershipBilling.php';
require __DIR__ . '/../src/Stock.php';
require __DIR__ . '/../src/Catalog.php';
require __DIR__ . '/../src/ProductBilling.php';
require __DIR__ . '/../src/BillingOverview.php';
require __DIR__ . '/../src/Dashboard.php';
require __DIR__ . '/../src/MonthlyReports.php';
require __DIR__ . '/../src/ContactContent.php';
require __DIR__ . '/../src/WebsiteContentFields.php';
require __DIR__ . '/../src/FooterContent.php';
require __DIR__ . '/../src/HomeContent.php';
require __DIR__ . '/../src/FacilitiesContent.php';
require __DIR__ . '/../src/TrainersContent.php';
require __DIR__ . '/../src/PricingContent.php';
require __DIR__ . '/../src/TestimonialContent.php';
require __DIR__ . '/../src/ShopContent.php';
require __DIR__ . '/../src/AdminSettings.php';
require __DIR__ . '/../src/GymBackup.php';
require __DIR__ . '/../src/BackupDownloads.php';
require __DIR__ . '/../src/LegacySqlImport.php';
require __DIR__ . '/../src/HolidayManager.php';
require __DIR__ . '/../src/MemberWebhook.php';
require __DIR__ . '/../src/BillingAttempts.php';
require __DIR__ . '/../src/InvoiceMailTransport.php';
require __DIR__ . '/../src/InvoiceMail.php';
require __DIR__ . '/../src/ProductMedia.php';
require __DIR__ . '/../src/InvoiceBalancePayments.php';
require __DIR__ . '/../src/DeploymentGate.php';
require __DIR__ . '/../src/StagingDeployment.php';

function respond(int $status, array $body): never
{
    http_response_code($status);
    echo json_encode($body, JSON_THROW_ON_ERROR);
    exit;
}

ini_set('display_errors', '0');
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');

if (($_SERVER['HTTPS'] ?? '') !== 'on') {
    respond(400, ['error' => 'HTTPS is required.']);
}

$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$method = $_SERVER['REQUEST_METHOD'];
if (strlen($_SERVER['QUERY_STRING'] ?? '') > 4096) {
    respond(414, ['error' => 'Query string is too long.']);
}
if ($method === 'GET' && array_filter($_GET, 'is_array')) {
    respond(422, ['error' => 'Query parameters must be scalar.']);
}
if ($path === '/' && $method === 'GET' && ($_SERVER['QUERY_STRING'] ?? '') === '__deploy_health=home'
    && ($_SERVER['HTTP_X_GYM_DEPLOY_HEALTH'] ?? '') === '1' && !isset($_COOKIE[Auth::SESSION_NAME])
    && (int) ($_SERVER['CONTENT_LENGTH'] ?? 0) === 0) {
    try {
        $private = getenv('GYM_PRIVATE_DIR') ?: '';
        $web = getenv('GYM_WEB_ROOT') ?: '';
        StagingDeployment::assertStagingTarget($private, $web);
        $updates = DeploymentGate::updatesDirectory($private);
        if (!file_exists($updates . '/maintenance') && !file_exists($updates . '/maintenance-pending')) {
            respond(404, ['error' => 'Authenticated maintenance probe is unavailable.']);
        }
        $timestamp = $_SERVER['HTTP_X_GYM_DEPLOY_TIMESTAMP'] ?? '';
        $requestId = $_SERVER['HTTP_X_GYM_DEPLOY_REQUEST_ID'] ?? '';
        $signature = $_SERVER['HTTP_X_GYM_DEPLOY_SIGNATURE'] ?? '';
        if (!DeploymentAuthenticator::verifyAndConsume($timestamp, $requestId, $signature, '', getenv('GYM_DEPLOY_HMAC_KEY') ?: '',
            $updates . '/nonces', time(), 'GET', '/')) {
            respond(401, ['error' => 'Authenticated health probe required.']);
        }
        $probeLock = DeploymentGate::authenticatedProbe($private);
        $home = $web . '/index.html';
        $realHome = realpath($home);
        $body = $realHome === $web . '/index.html' && !is_link($home) ? file_get_contents($home) : false;
        if (!is_string($body) || strlen($body) > 2 * 1024 * 1024
            || !str_contains($body, 'id="root"') || !str_contains($body, '/assets/')) {
            respond(503, ['error' => 'Staging homepage health check failed.']);
        }
        http_response_code(200);
        header('Content-Type: text/html; charset=utf-8');
        header('Cache-Control: no-store');
        header('X-Content-Type-Options: nosniff');
        echo $body;
        exit;
    } catch (Throwable) {
        respond(503, ['error' => 'Staging homepage health check failed.']);
    }
}
$routes = [
    '/api/auth/session' => 'GET',
    '/api/auth/login' => 'POST',
    '/api/auth/logout' => 'POST',
    '/api/auth/admin' => 'GET',
    '/api/attendance/history' => 'GET',
    '/api/attendance/grid' => 'GET',
    '/api/attendance/holiday' => 'POST',
    '/api/attendance/change' => 'POST',
    '/api/members' => 'GET',
    '/api/members/details' => 'GET',
    '/api/admin/settings' => 'GET',
    '/api/admin/settings/save' => 'POST',
    '/api/admin/backups' => 'GET',
    '/api/admin/backups/download' => 'GET',
    '/api/admin/historical-document' => 'GET',
    '/api/admin/legacy-import' => 'POST',
    '/api/admin/holidays' => 'GET',
    '/api/admin/holiday-templates' => 'GET',
    '/api/admin/holidays/change' => 'POST',
    '/api/members/plans' => 'GET',
    '/api/members/fees' => 'GET',
    '/api/members/fee-schedule' => 'POST',
    '/api/membership/payments' => 'POST',
    '/api/membership/outstanding' => 'GET',
    '/api/membership/payment-history' => 'GET',
    '/api/invoices/receipt' => 'GET',
    '/api/invoices' => 'GET',
    '/api/admin/dashboard' => 'GET',
    '/api/admin/reports' => 'GET',
    '/api/public/contact' => 'GET',
    '/api/studio/contact' => 'GET',
    '/api/studio/contact/save' => 'POST',
    '/api/public/footer' => 'GET',
    '/api/public/home' => 'GET',
    '/api/studio/home' => 'GET',
    '/api/studio/home/save' => 'POST',
    '/api/public/facilities' => 'GET',
    '/api/studio/facilities' => 'GET',
    '/api/studio/facilities/save' => 'POST',
    '/api/studio/media/upload' => 'POST',
    '/api/public/trainers' => 'GET',
    '/api/studio/trainers' => 'GET',
    '/api/studio/trainers/save' => 'POST',
    '/api/public/pricing' => 'GET',
    '/api/studio/pricing' => 'GET',
    '/api/studio/pricing/save' => 'POST',
    '/api/studio/testimonials' => 'GET',
    '/api/studio/testimonials/save' => 'POST',
    '/api/public/shop' => 'GET',
    '/api/studio/proshop' => 'GET',
    '/api/studio/proshop/save' => 'POST',
    '/api/studio/footer/save' => 'POST',
    '/api/billing/attempt' => 'GET',
    '/api/billing/attempt/change' => 'POST',
    '/api/invoices/email' => 'GET',
    '/api/invoices/email/send' => 'POST',
    '/api/invoices/email/reconcile' => 'POST',
    '/api/invoices/payments' => 'POST',
    '/api/invoices/products/issue' => 'POST',
    '/api/invoices/services/issue' => 'POST',
    '/api/invoices/training-plans' => 'GET',
    '/api/invoices/products/cancel' => 'POST',
    '/api/membership/cancel-invoice' => 'POST',
    '/api/inventory/stock' => 'POST',
    '/api/inventory/stock-history' => 'GET',
    '/api/inventory/catalog' => 'GET',
    '/api/inventory/variants' => 'GET',
    '/api/inventory/suppliers' => 'GET',
    '/api/inventory/catalog/save' => 'POST',
    '/api/inventory/catalog/delete' => 'POST',
    '/api/inventory/catalog/activation' => 'POST',
    '/api/inventory/media/upload' => 'POST',
    '/api/media/product' => 'GET',
    '/api/members/save' => 'POST',
    '/api/members/import-csv' => 'POST',
    '/api/members/change' => 'POST',
    '/api/members/photo' => 'GET',
    '/api/members/upload-photo' => 'POST',
    '/api/deploy' => 'POST',
];
if (!isset($routes[$path])) {
    respond(404, ['error' => 'Route not found.']);
}
if ($method !== $routes[$path]) {
    header('Allow: ' . $routes[$path]);
    respond(405, ['error' => 'Method not allowed.']);
}

if ($path === '/api/deploy') {
    if (!str_starts_with(strtolower($_SERVER['CONTENT_TYPE'] ?? ''), 'application/json')) {
        respond(415, ['error' => 'JSON is required.']);
    }
    if ((int) ($_SERVER['CONTENT_LENGTH'] ?? 0) > 8192) respond(413, ['error' => 'Deployment request is too large.']);
    $rawBody = file_get_contents('php://input', false, null, 0, 8193);
    if (!is_string($rawBody) || strlen($rawBody) > 8192) respond(413, ['error' => 'Deployment request is too large.']);
    try {
        $deployment = new StagingDeployment();
        [$status, $result] = $deployment->handle($rawBody, [
            'timestamp' => $_SERVER['HTTP_X_GYM_DEPLOY_TIMESTAMP'] ?? '',
            'request-id' => $_SERVER['HTTP_X_GYM_DEPLOY_REQUEST_ID'] ?? '',
            'signature' => $_SERVER['HTTP_X_GYM_DEPLOY_SIGNATURE'] ?? '',
        ]);
    } catch (Throwable) {
        respond(503, ['error' => 'Staging deployment endpoint is unavailable.']);
    }
    respond($status, $result);
}

$privateDirectory = getenv('GYM_PRIVATE_DIR') ?: '';
if ($privateDirectory !== '') {
    try {
        $updates = DeploymentGate::updatesDirectory($privateDirectory);
        $maintenance = file_exists($updates . '/maintenance') || is_link($updates . '/maintenance')
            || file_exists($updates . '/maintenance-pending') || is_link($updates . '/maintenance-pending');
        $probe = in_array($path, ['/api/auth/session', '/api/members'], true)
            && $method === 'GET' && ($_SERVER['QUERY_STRING'] ?? '') === ''
            && (int) ($_SERVER['CONTENT_LENGTH'] ?? 0) === 0 && !isset($_COOKIE[Auth::SESSION_NAME]);
        if ($maintenance && $probe) {
            $timestamp = $_SERVER['HTTP_X_GYM_DEPLOY_TIMESTAMP'] ?? '';
            $requestId = $_SERVER['HTTP_X_GYM_DEPLOY_REQUEST_ID'] ?? '';
            $signature = $_SERVER['HTTP_X_GYM_DEPLOY_SIGNATURE'] ?? '';
            if (!DeploymentAuthenticator::verifyAndConsume($timestamp, $requestId, $signature, '', getenv('GYM_DEPLOY_HMAC_KEY') ?: '',
                $updates . '/nonces', time(), 'GET', $path)) {
                respond(401, ['error' => 'Authenticated health probe required.']);
            }
            $applicationLock = DeploymentGate::authenticatedProbe($privateDirectory);
        } else {
            $applicationLock = DeploymentGate::shared($privateDirectory);
        }
    } catch (Throwable) {
        respond(503, ['error' => 'The gym API is temporarily unavailable.']);
    }
    if ($applicationLock === false) respond(503, ['error' => 'The gym site is in maintenance.']);
}

try {
    $uploadFields = match ($path) {
        '/api/members/upload-photo' => ['memberId'],
        '/api/inventory/media/upload', '/api/studio/media/upload' => [],
        default => null,
    };
    $limit = match ($path) {
        '/api/auth/login' => 4096,
        '/api/admin/legacy-import' => 8 * 1024 * 1024,
        '/api/members/import-csv' => 2 * 1024 * 1024,
        default => $uploadFields === null ? 65536 : 6 * 1024 * 1024,
    };
    if ($method === 'POST' && (int) ($_SERVER['CONTENT_LENGTH'] ?? 0) > $limit) {
        respond(413, ['error' => 'Request body is too large.']);
    }
    if ($path === '/api/public/shop') {
        respond(200, (new ShopContent(database()))->read(false));
    }
    if ($path === '/api/public/pricing') {
        respond(200, (new PricingContent(database()))->read(false));
    }
    if ($path === '/api/public/trainers') {
        respond(200, (new TrainersContent(database()))->read(false));
    }
    if ($path === '/api/public/facilities') {
        respond(200, (new FacilitiesContent(database()))->read(false));
    }
    if ($path === '/api/public/home') {
        respond(200, (new HomeContent(database()))->read(false));
    }
    if ($path === '/api/public/footer') {
        respond(200, (new FooterContent(database()))->read());
    }
    if ($path === '/api/public/contact') {
        respond(200, (new ContactContent(database()))->read(false));
    }
    if ($path === '/api/media/product') {
        $db = database();
        $media = new ProductMedia($db);
        $key = $_GET['key'] ?? null;
        $media->stream($key, false);
        if (isset($_COOKIE[Auth::SESSION_NAME])) {
            Auth::startSession();
            if (((new Auth($db))->user()['role'] ?? null) === 'admin') $media->stream($key, true);
        }
        respond(404, ['error' => 'Image not found.']);
    }
    if (!isset($_COOKIE[Auth::SESSION_NAME]) && $path !== '/api/auth/session') {
        if ($method === 'POST') {
            respond(403, ['error' => 'Invalid CSRF token.']);
        }
        respond(401, ['error' => 'Administrator access is required.']);
    }
    Auth::startSession();
    if ($method === 'POST' && !Auth::acceptsCsrf($_SERVER['HTTP_X_CSRF_TOKEN'] ?? null)) {
        respond(403, ['error' => 'Invalid CSRF token.']);
    }
    if ($path === '/api/auth/session' && !isset($_SESSION['account'])) {
        respond(200, ['user' => null, 'csrfToken' => Auth::csrf()]);
    }
    if (!isset($_SESSION['account']) && $path !== '/api/auth/login') {
        if ($path === '/api/auth/logout') {
            respond(200, ['user' => null, 'csrfToken' => Auth::csrf()]);
        }
        respond(401, ['error' => 'Administrator access is required.']);
    }
    $db = database();
    $auth = new Auth($db);
    if (!in_array($path, ['/api/auth/session', '/api/auth/login', '/api/auth/logout'], true)) {
        $user = $auth->user();
        if (($user['role'] ?? null) !== 'admin') {
            respond($user === null ? 401 : 403, ['error' => 'Administrator access is required.']);
        }
    }
    if (isset($user) && $path !== '/api/auth/admin') {
        session_write_close();
    }
    $type = strtolower(trim(explode(';', $_SERVER['CONTENT_TYPE'] ?? '')[0]));
    if ($uploadFields !== null) {
        if ($type !== 'multipart/form-data') {
            respond(415, ['error' => 'Multipart form data is required.']);
        }
        if (array_diff(array_keys($_POST), $uploadFields) || array_diff(array_keys($_FILES), ['photo'])) {
            respond(422, ['error' => 'Unexpected upload fields.']);
        }
        if (($_FILES['photo']['error'] ?? null) === UPLOAD_ERR_INI_SIZE) {
            respond(413, ['error' => 'Uploaded image is too large.']);
        }
        if (!$auth->acceptsExpensiveRequest('upload', $user['id'])) {
            header('Retry-After: 900');
            respond(429, ['error' => 'Too many image uploads. Try again later.']);
        }
    }
    if ($path === '/api/attendance/history') {
        [$status, $result] = (new Attendance($db))->history($_GET['memberId'] ?? null);
        respond($status, $result);
    }
    if ($path === '/api/attendance/grid') {
        [$status, $result] = (new Attendance($db))->grid($_GET);
        respond($status, $result);
    }
    if ($path === '/api/members' || $path === '/api/members/details') {
        $members = new Members($db);
        [$status, $result] = $path === '/api/members' ? $members->list($_GET) : $members->details($_GET['id'] ?? null);
        respond($status, $result);
    }
    if ($path === '/api/admin/settings') {
        respond(200, (new AdminSettings($db))->read());
    }
    if ($path === '/api/admin/holidays') {
        [$status, $result] = (new HolidayManager($db))->month($_GET);
        respond($status, $result);
    }
    if ($path === '/api/admin/holiday-templates') {
        respond(200, (new HolidayManager($db))->templates());
    }
    if ($path === '/api/admin/backups') {
        respond(200, (new BackupDownloads($db))->listing());
    }
    if ($path === '/api/admin/backups/download') {
        (new BackupDownloads($db))->stream($_GET['file'] ?? null, $user['id']);
        respond(404, ['error' => 'Backup archive was not found.']);
    }
    if ($path === '/api/admin/historical-document') {
        (new HistoricalDocuments($db))->download($_GET['key'] ?? null);
        respond(404, ['error' => 'Historical document was not found.']);
    }
    if ($path === '/api/members/plans') {
        $plans = $db->query("SELECT id, title FROM pricing_items WHERE kind = 'plan' AND is_active = 1 ORDER BY sort_order, id")
            ->fetchAll(PDO::FETCH_ASSOC);
        respond(200, ['plans' => array_map(static fn (array $plan): array => $plan + ['is_active' => true], $plans)]);
    }
    if ($path === '/api/members/photo') {
        (new MemberPhotos($db))->download($_GET['key'] ?? null);
        respond(404, ['error' => 'Photo was not found.']);
    }
    if ($path === '/api/members/fees') {
        [$status, $result] = (new MembershipFees($db))->status($_GET['id'] ?? null);
        respond($status, $result);
    }
    if ($path === '/api/membership/outstanding') {
        [$status, $result] = (new MembershipFees($db))->outstanding($_GET['page'] ?? 1);
        respond($status, $result);
    }
    if ($path === '/api/inventory/stock-history') {
        [$status, $result] = (new Stock($db))->history($_GET['variantId'] ?? null);
        respond($status, $result);
    }
    if (in_array($path, ['/api/inventory/catalog', '/api/inventory/variants', '/api/inventory/suppliers'], true)) {
        $catalog = new Catalog($db);
        [$status, $result] = match ($path) {
            '/api/inventory/catalog' => $catalog->listing($_GET),
            '/api/inventory/variants' => $catalog->variantsPage($_GET),
            default => $catalog->suppliers(),
        };
        respond($status, $result);
    }
    if ($path === '/api/membership/payment-history' || $path === '/api/invoices/receipt') {
        $billing = new MembershipBilling($db);
        [$status, $result] = $path === '/api/invoices/receipt'
            ? $billing->receipt($_GET['id'] ?? null)
            : $billing->history($_GET['id'] ?? null);
        respond($status, $result);
    }
    if ($path === '/api/invoices') {
        [$status, $result] = (new BillingOverview($db))->invoices($_GET);
        respond($status, $result);
    }
    if ($path === '/api/invoices/training-plans') {
        $plans = $db->query('SELECT id, name AS title, details AS price, TRUE AS is_active FROM personal_training_plans
            WHERE is_active = 1 ORDER BY sort_order, id')->fetchAll(PDO::FETCH_ASSOC);
        respond(200, ['plans' => $plans]);
    }
    if ($path === '/api/admin/dashboard') {
        [$status, $result] = (new Dashboard($db))->overview($_GET);
        respond($status, $result);
    }
    if ($path === '/api/admin/reports') {
        if (!$auth->acceptsExpensiveRequest('report', $user['id'])) {
            header('Retry-After: 900');
            respond(429, ['error' => 'Too many report requests. Try again later.']);
        }
        [$status, $result] = (new MonthlyReports($db))->load($_GET);
        respond($status, $result);
    }
    if ($path === '/api/studio/contact') {
        respond(200, (new ContactContent($db))->read(true));
    }
    if ($path === '/api/studio/home') {
        respond(200, (new HomeContent($db))->read(true));
    }
    if ($path === '/api/studio/facilities') {
        respond(200, (new FacilitiesContent($db))->read(true));
    }
    if ($path === '/api/studio/trainers') {
        respond(200, (new TrainersContent($db))->read(true));
    }
    if ($path === '/api/studio/pricing') {
        respond(200, (new PricingContent($db))->read(true));
    }
    if ($path === '/api/studio/testimonials') {
        respond(200, ['items' => (new TestimonialContent($db))->read(true)]);
    }
    if ($path === '/api/studio/proshop') {
        respond(200, (new ShopContent($db))->read(true));
    }
    if ($path === '/api/studio/media/upload') {
        [$status, $result] = (new ProductMedia($db))->upload($_FILES['photo'] ?? null, $user['id'], 'studio.image.upload');
        respond($status, $result);
    }
    if ($path === '/api/billing/attempt') {
        [$status, $result] = (new BillingAttempts($db))->retrieve($user['id']);
        respond($status, $result);
    }
    if ($path === '/api/invoices/email') {
        [$status, $result] = (new InvoiceMail($db))->status($_GET['id'] ?? null);
        respond($status, $result);
    }
    if ($path === '/api/members/upload-photo') {
        [$status, $result] = (new MemberPhotos($db))->upload($_POST['memberId'] ?? null, $_FILES['photo'] ?? null, $user['id']);
        respond($status, $result);
    }
    if ($path === '/api/inventory/media/upload') {
        [$status, $result] = (new ProductMedia($db))->upload($_FILES['photo'] ?? null, $user['id']);
        respond($status, $result);
    }
    if ($method === 'POST' && $path !== '/api/auth/logout') {
        if ($type !== 'application/json') {
            respond(415, ['error' => 'JSON is required.']);
        }
        $body = file_get_contents('php://input', false, null, 0, $limit + 1);
        if ($body === false || strlen($body) > $limit) {
            respond(413, ['error' => 'Request body is too large.']);
        }
        $input = json_decode($body, true, 32);
        if (!is_array($input) || !str_starts_with(ltrim($body), '{')) {
            respond(400, ['error' => 'Invalid request body.']);
        }
        $fields = match ($path) {
            '/api/auth/login' => ['email', 'password'],
            '/api/members/import-csv' => ['rows'],
            '/api/members/change' => ['action', 'ids', 'notes', 'all'],
            '/api/members/fee-schedule' => ['memberId', 'mode', 'token'],
            '/api/admin/legacy-import' => ['dryRun', 'members', 'memberships', 'bills'],
            '/api/attendance/change' => ['memberId', 'date', 'action'],
            '/api/attendance/holiday' => ['date', 'action', 'name'],
            '/api/admin/holidays/change' => ['action', 'name', 'date', 'month', 'day', 'id', 'active', 'days'],
            '/api/invoices/email/send' => ['invoiceId', 'expectedEmail', 'retryId'],
            '/api/invoices/email/reconcile' => ['invoiceId', 'evidence'],
            '/api/membership/cancel-invoice', '/api/invoices/products/cancel' => ['invoiceId', 'reason'],
            '/api/inventory/stock' => ['variantId', 'type', 'quantityDelta', 'supplierId', 'reference', 'notes', 'costPriceMinor'],
            '/api/inventory/catalog/save' => ['entity', 'id', 'fields', 'openingStock'],
            '/api/inventory/catalog/delete' => ['entity', 'id'],
            '/api/inventory/catalog/activation' => ['ids', 'active'],
            '/api/studio/contact/save' => ['action', 'id', 'content', 'faq'],
            '/api/studio/footer/save' => ['content'],
            '/api/studio/home/save' => ['action', 'id', 'content', 'list', 'item'],
            '/api/studio/facilities/save', '/api/studio/pricing/save', '/api/studio/proshop/save' => ['action', 'id', 'content', 'item'],
            '/api/studio/trainers/save' => ['action', 'id', 'item', 'content', 'entity'],
            '/api/studio/testimonials/save' => ['action', 'id', 'item'],
            default => null,
        };
        if ($fields !== null && array_diff(array_keys($input), $fields)) {
            respond(422, ['error' => 'Unexpected request fields.']);
        }
        if ($path === '/api/studio/contact/save') {
            [$status, $result] = (new ContactContent($db))->save($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/studio/footer/save') {
            [$status, $result] = (new FooterContent($db))->save($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/studio/home/save') {
            [$status, $result] = (new HomeContent($db))->save($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/studio/facilities/save') {
            [$status, $result] = (new FacilitiesContent($db))->save($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/studio/trainers/save') {
            [$status, $result] = (new TrainersContent($db))->save($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/studio/pricing/save') {
            [$status, $result] = (new PricingContent($db))->save($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/studio/testimonials/save') {
            [$status, $result] = (new TestimonialContent($db))->save($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/studio/proshop/save') {
            [$status, $result] = (new ShopContent($db))->save($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/admin/settings/save') {
            [$status, $result] = (new AdminSettings($db))->save($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/admin/legacy-import') {
            [$status, $result] = (new LegacySqlImport($db))->run($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/admin/holidays/change') {
            [$status, $result] = (new HolidayManager($db))->change($input, $user['id']);
            respond($status, $result);
        }
        if (in_array($path, ['/api/membership/payments', '/api/invoices/payments', '/api/invoices/products/issue', '/api/invoices/services/issue'], true)) {
            [$status, $result] = (new BillingAttempts($db))->direct(substr($path, 4), $input, $_SERVER['HTTP_IDEMPOTENCY_KEY'] ?? null, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/attendance/change') {
            [$status, $result] = (new Attendance($db))->change($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/attendance/holiday') {
            [$status, $result] = (new Attendance($db))->holiday($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/billing/attempt/change') {
            [$status, $result] = (new BillingAttempts($db))->change($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/invoices/email/send' || $path === '/api/invoices/email/reconcile') {
            $mail = new InvoiceMail($db);
            [$status, $result] = $path === '/api/invoices/email/send' ? $mail->send($input, $user['id']) : $mail->reconcile($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/membership/cancel-invoice') {
            [$status, $result] = (new MembershipBilling($db))->cancel($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/invoices/products/cancel') {
            [$status, $result] = (new ProductBilling($db))->cancel($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/inventory/stock') {
            [$status, $result] = (new Stock($db))->adjust($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/inventory/catalog/save' || $path === '/api/inventory/catalog/delete') {
            $catalog = new Catalog($db);
            [$status, $result] = $path === '/api/inventory/catalog/save'
                ? $catalog->save($input, $user['id']) : $catalog->delete($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/inventory/catalog/activation') {
            [$status, $result] = (new Catalog($db))->activateProducts($input, $user['id']);
            respond($status, $result);
        }
        if ($path === '/api/members/fee-schedule') {
            $memberId = $input['memberId'] ?? null;
            $mode = $input['mode'] ?? null;
            if (!is_int($memberId) || $memberId < 1 || !in_array($mode, ['preview', 'apply'], true)
                || ($mode === 'apply' && (!is_string($input['token'] ?? null) || !preg_match('/^[a-f0-9]{64}$/D', $input['token'])))) {
                respond(422, ['error' => 'Invalid fee schedule request.']);
            }
            try {
                respond(200, (new MembershipFeeSchedule($db))->member($memberId, $mode, $mode === 'apply' ? $input['token'] : null, $user['id']));
            } catch (DomainException $error) {
                respond(409, ['error' => $error->getMessage()]);
            }
        }
        if ($path === '/api/members/save' || $path === '/api/members/change') {
            $members = new Members($db);
            [$status, $result] = $path === '/api/members/save'
                ? $members->save($input, $user['id'])
                : $members->change($input, $user['id']);
            if ($path === '/api/members/save' && ($status === 200 || $status === 201)) {
                $event = $status === 201 ? 'member_created' : 'member_updated';
                $result['notification'] = MemberWebhook::notify($event, 'admin_manual', [$result['member']['member_id']]);
            }
            respond($status, $result);
        }
        if ($path === '/api/members/import-csv') {
            [$status, $result] = (new Members($db))->importCsv($input, $user['id']);
            if ($status === 200) {
                $result['notification'] = MemberWebhook::notify('members_imported', 'admin_csv_import', $result['memberIds']);
                unset($result['memberIds']);
            }
            respond($status, $result);
        }
        if ($path !== '/api/auth/login') {
            respond(404, ['error' => 'Route not found.']);
        }
        $status = $auth->login($input, $_SERVER['REMOTE_ADDR'] ?? '');
        if ($status !== 200) {
            if ($status === 429) header('Retry-After: 900');
            respond($status, ['error' => $status === 429 ? 'Try again later.' : 'Invalid credentials.']);
        }
    }
    if ($path === '/api/auth/logout') {
        $auth->logout();
    }
    if ($path === '/api/auth/admin') {
        respond(200, ['user' => $user, 'csrfToken' => Auth::csrf()]);
    }
    respond(200, ['user' => $auth->user(), 'csrfToken' => Auth::csrf()]);
} catch (Throwable $error) {
    error_log('Gym API request failed: ' . $error::class . ' (' . $error->getCode() . ')');
    respond(500, ['error' => 'The request could not be completed.']);
}
