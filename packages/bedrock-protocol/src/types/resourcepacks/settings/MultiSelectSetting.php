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
use pmmp\encoding\VarInt;
use pocketmine\network\mcpe\protocol\PacketDecodeException;
use pocketmine\network\mcpe\protocol\serializer\CommonTypes;

final class MultiSelectSetting extends SettingDefinition{
	public const ID = 4;

	public const MAX_DEFAULTS = 20;

	/**
	 * @param DropdownOption[] $options
	 * @param string[]         $defaults
	 * @phpstan-param list<DropdownOption> $options
	 * @phpstan-param list<string>         $defaults
	 */
	public function __construct(
		private readonly string $name,
		private readonly string $text,
		private readonly array $options,
		private readonly array $defaults,
		private readonly string $selectionText
	){}

	public function getVariantId() : int{ return self::ID; }

	public function getType() : SettingType{ return SettingType::MULTISELECT; }

	public function getName() : string{ return $this->name; }

	public function getText() : string{ return $this->text; }

	/**
	 * @return DropdownOption[]
	 * @phpstan-return list<DropdownOption>
	 */
	public function getOptions() : array{ return $this->options; }

	/**
	 * @return string[]
	 * @phpstan-return list<string>
	 */
	public function getDefaults() : array{ return $this->defaults; }

	public function getSelectionText() : string{ return $this->selectionText; }

	public static function read(ByteBufferReader $in) : self{
		self::readType($in, SettingType::MULTISELECT);
		$name = CommonTypes::getString($in);
		$text = CommonTypes::getString($in);
		$options = DropdownOption::readOptions($in);

		$count = VarInt::readUnsignedInt($in);
		if($count > self::MAX_DEFAULTS){
			throw new PacketDecodeException("Expected at most " . self::MAX_DEFAULTS . " defaults, got " . $count);
		}
		$defaults = [];
		for($i = 0; $i < $count; ++$i){
			$defaults[] = CommonTypes::getString($in);
		}

		$selectionText = CommonTypes::getString($in);

		return new self($name, $text, $options, $defaults, $selectionText);
	}

	protected function writeFields(ByteBufferWriter $out) : void{
		CommonTypes::putString($out, $this->name);
		CommonTypes::putString($out, $this->text);
		DropdownOption::writeOptions($out, $this->options);
		CommonTypes::writeList($out, $this->defaults, CommonTypes::putString(...));
		CommonTypes::putString($out, $this->selectionText);
	}
}
