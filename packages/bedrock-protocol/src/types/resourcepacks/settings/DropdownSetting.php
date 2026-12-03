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

final class DropdownSetting extends SettingDefinition{
	public const ID = 3;

	/**
	 * @param DropdownOption[] $options
	 * @phpstan-param list<DropdownOption> $options
	 */
	public function __construct(
		private readonly string $name,
		private readonly string $text,
		private readonly array $options,
		private readonly string $default
	){}

	public function getVariantId() : int{ return self::ID; }

	public function getType() : SettingType{ return SettingType::DROPDOWN; }

	public function getName() : string{ return $this->name; }

	public function getText() : string{ return $this->text; }

	/**
	 * @return DropdownOption[]
	 * @phpstan-return list<DropdownOption>
	 */
	public function getOptions() : array{ return $this->options; }

	public function getDefault() : string{ return $this->default; }

	public static function read(ByteBufferReader $in) : self{
		self::readType($in, SettingType::DROPDOWN);
		$name = CommonTypes::getString($in);
		$text = CommonTypes::getString($in);
		$options = DropdownOption::readOptions($in);
		$default = CommonTypes::getString($in);

		return new self($name, $text, $options, $default);
	}

	protected function writeFields(ByteBufferWriter $out) : void{
		CommonTypes::putString($out, $this->name);
		CommonTypes::putString($out, $this->text);
		DropdownOption::writeOptions($out, $this->options);
		CommonTypes::putString($out, $this->default);
	}
}
