<?php
declare(strict_types=1);

// Copy to gym-private/migration.php, separate from the web runtime credentials.
return [
    'GYM_DB_DSN' => 'mysql:host=localhost;dbname=ACCOUNT_gym;charset=utf8mb4',
    'GYM_DB_USER' => 'ACCOUNT_gym_ddl',
    'GYM_DB_PASSWORD' => '',
];
