<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

class AiConversation extends Model
{
    protected $fillable = ['user_id', 'title', 'revision', 'working_state'];

    protected function casts(): array
    {
        return ['revision' => 'integer', 'working_state' => 'array'];
    }

    public function messages(): HasMany
    {
        return $this->hasMany(AiMessage::class);
    }
}
