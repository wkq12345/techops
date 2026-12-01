<?php

namespace Tests\Feature\Operations;

use Database\Seeders\SearchInventorySeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use RuntimeException;
use Tests\TestCase;

class SearchInventorySeederTest extends TestCase
{
    use RefreshDatabase;

    public function test_search_fixture_seeder_refuses_a_non_isolated_database(): void
    {
        $this->expectException(RuntimeException::class);
        $this->expectExceptionMessage('isolated Docker database');

        $this->seed(SearchInventorySeeder::class);
    }
}

