<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('hardware_data_sources', function (Blueprint $table): void {
            $table->id();
            $table->string('source_key', 80);
            $table->string('version', 32);
            $table->string('sha256', 64);
            $table->text('source_url');
            $table->string('license', 64);
            $table->date('acquired_on');
            $table->jsonb('source_metadata');
            $table->jsonb('quality_report');
            $table->timestampTz('imported_at');
            $table->unique(['source_key', 'version']);
        });

        Schema::create('hardware_catalogue', function (Blueprint $table): void {
            $table->id();
            $table->foreignId('hardware_data_source_id')->constrained()->restrictOnDelete();
            $table->string('external_id', 120);
            $table->string('category', 24);
            $table->string('vendor');
            $table->string('model');
            $table->jsonb('specifications');
            $table->jsonb('original_record');
            $table->boolean('generic_gpu_family');
            $table->unique(['hardware_data_source_id', 'external_id']);
            $table->index(['category', 'id']);
        });

        Schema::create('product_hardware_mappings', function (Blueprint $table): void {
            $table->id();
            $table->foreignId('product_id')->unique()->constrained()->cascadeOnDelete();
            $table->foreignId('hardware_catalogue_id')->constrained('hardware_catalogue')->restrictOnDelete();
            $table->timestampTz('mapped_at');
        });
    }

    public function down(): void
    {
        throw new RuntimeException('Removing hardware catalogue tables requires explicit approval.');
    }
};

