<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class AiMessage extends Model
{
    protected $fillable = ['turn_id', 'payload'];

    protected function casts(): array
    {
        return ['payload' => 'array'];
    }
}
