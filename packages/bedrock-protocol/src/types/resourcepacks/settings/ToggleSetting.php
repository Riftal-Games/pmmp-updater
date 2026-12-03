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

final class ToggleSetting extends SettingDefinition{
	public const ID = 2;

	public function __construct(
		private readonly string $name,
		private readonly string $text,
		private readonly bool $default
	){}

	public function getVariantId() : int{ return self::ID; }

	public function getType() : SettingType{ return SettingType::TOGGLE; }

	public function getName() : string{ return $this->name; }

	public function getText() : string{ return $this->text; }

	public function getDefault() : bool{ return $this->default; }

	public static function read(ByteBufferReader $in) : self{
		self::readType($in, SettingType::TOGGLE);
		$name = CommonTypes::getString($in);
		$text = CommonTypes::getString($in);
		$default = CommonTypes::getBool($in);

		return new self($name, $text, $default);
	}

	protected function writeFields(ByteBufferWriter $out) : void{
		CommonTypes::putString($out, $this->name);
		CommonTypes::putString($out, $this->text);
		CommonTypes::putBool($out, $this->default);
	}
}
