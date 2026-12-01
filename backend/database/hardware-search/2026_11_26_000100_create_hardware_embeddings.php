<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

return new class extends Migration
{
    public function up(): void
    {
        DB::statement('CREATE EXTENSION IF NOT EXISTS vector');
        DB::statement(<<<'SQL'
            CREATE TABLE hardware_embeddings (
                hardware_catalogue_id bigint PRIMARY KEY REFERENCES hardware_catalogue(id) ON DELETE CASCADE,
                embedding vector(384) NOT NULL,
                model_id text NOT NULL,
                model_revision text NOT NULL,
                content_checksum char(64) NOT NULL,
                search_text text NOT NULL,
                generated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
            SQL);
    }

    public function down(): void
    {
        throw new RuntimeException('Removing hardware embeddings requires explicit approval.');
    }
};

