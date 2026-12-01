<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

return new class extends Migration
{
    public function up(): void
    {
        if (config('database.default') !== 'pgsql' || ! in_array(DB::selectOne('SELECT current_database() AS name')->name, ['techops_search', 'techops_dev'], true)) {
            throw new RuntimeException('Hardware documents require a TechOps development or search PostgreSQL database.');
        }

        DB::statement(<<<'SQL'
            CREATE TABLE hardware_documents (
                id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                source_key text NOT NULL,
                title text NOT NULL,
                publisher text NOT NULL,
                source_url text NOT NULL,
                version text NOT NULL,
                source_checksum char(64) NOT NULL,
                content_checksum char(64) NOT NULL,
                acquired_on date NOT NULL,
                usage_terms text NOT NULL,
                ingested_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (source_key, version, source_checksum)
            )
            SQL);
        DB::statement(<<<'SQL'
            CREATE TABLE hardware_document_chunks (
                id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                document_id bigint NOT NULL REFERENCES hardware_documents(id),
                position integer NOT NULL,
                heading text NOT NULL,
                page integer CHECK (page > 0),
                content text NOT NULL,
                content_checksum char(64) NOT NULL,
                search_terms tsvector GENERATED ALWAYS AS (to_tsvector('english', heading || ' ' || content)) STORED,
                UNIQUE (document_id, position)
            )
            SQL);
        DB::statement('CREATE INDEX hardware_document_chunks_terms ON hardware_document_chunks USING gin (search_terms)');
        DB::statement(<<<'SQL'
            CREATE TABLE hardware_document_parts (
                document_id bigint NOT NULL REFERENCES hardware_documents(id),
                hardware_catalogue_id bigint NOT NULL REFERENCES hardware_catalogue(id),
                PRIMARY KEY (document_id, hardware_catalogue_id)
            )
            SQL);
        DB::statement('CREATE INDEX hardware_document_parts_catalogue ON hardware_document_parts (hardware_catalogue_id)');
        DB::statement(<<<'SQL'
            CREATE TABLE hardware_document_embeddings (
                chunk_id bigint NOT NULL REFERENCES hardware_document_chunks(id),
                model_id text NOT NULL,
                model_revision text NOT NULL,
                embedding vector(384) NOT NULL,
                generated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (chunk_id, model_id, model_revision)
            )
            SQL);
    }

    public function down(): void
    {
        throw new RuntimeException('Removing hardware documents requires explicit approval.');
    }
};
