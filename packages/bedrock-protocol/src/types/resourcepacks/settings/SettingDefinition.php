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

/**
 * One item of RemotePackSettingsPack's SettingsDef: the variant index, then the setting,
 * whose own first field is its SettingType.
 */
abstract class SettingDefinition{

	abstract public function getVariantId() : int;

	abstract public function getType() : SettingType;

	abstract protected function writeFields(ByteBufferWriter $out) : void;

	public static function read(ByteBufferReader $in) : self{
		return match(VarInt::readUnsignedInt($in)){
			LabelSetting::ID => LabelSetting::read($in),
			SliderSetting::ID => SliderSetting::read($in),
			ToggleSetting::ID => ToggleSetting::read($in),
			DropdownSetting::ID => DropdownSetting::read($in),
			MultiSelectSetting::ID => MultiSelectSetting::read($in),
			default => throw new PacketDecodeException("Unknown SettingsDef variant"),
		};
	}

	public function write(ByteBufferWriter $out) : void{
		VarInt::writeUnsignedInt($out, $this->getVariantId());
		CommonTypes::putString($out, $this->getType()->value);
		$this->writeFields($out);
	}

	/**
	 * The setting's type field must name the variant it arrived under.
	 *
	 * @throws PacketDecodeException
	 */
	protected static function readType(ByteBufferReader $in, SettingType $expected) : void{
		$type = SettingType::fromPacket(CommonTypes::getString($in));
		if($type !== $expected){
			throw new PacketDecodeException("Expected setting type " . $expected->value . ", got " . $type->value);
		}
	}
}
