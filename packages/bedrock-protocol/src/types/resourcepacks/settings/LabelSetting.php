<?php

/*
 * This file is part of BedrockProtocol.
 * Copyright (C) 2014-2022 PocketMine Team <https://github.com/pmmp/BedrockProtocol>
 *
 * BedrockProtocol is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Lesser General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

declare(strict_types=1);

namespace pocketmine\network\mcpe\protocol\types\resourcepacks\settings;

use pmmp\encoding\ByteBufferReader;
use pmmp\encoding\ByteBufferWriter;
use pocketmine\network\mcpe\protocol\serializer\CommonTypes;

final class LabelSetting extends SettingDefinition{
	public const ID = 0;

	public function __construct(
		private readonly string $text
	){}

	public function getVariantId() : int{ return self::ID; }

	public function getType() : SettingType{ return SettingType::LABEL; }

	public function getText() : string{ return $this->text; }

	public static function read(ByteBufferReader $in) : self{
		self::readType($in, SettingType::LABEL);
		return new self(CommonTypes::getString($in));
	}

	protected function writeFields(ByteBufferWriter $out) : void{
		CommonTypes::putString($out, $this->text);
	}
}
