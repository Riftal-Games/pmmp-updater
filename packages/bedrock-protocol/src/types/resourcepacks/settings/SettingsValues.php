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
use pmmp\encoding\LE;
use pmmp\encoding\VarInt;
use pocketmine\network\mcpe\protocol\PacketDecodeException;
use pocketmine\network\mcpe\protocol\serializer\CommonTypes;
use function count;
use function is_bool;
use function is_float;
use function is_string;

/**
 * RemotePackSettingsPack's SettingsValues: a map of setting name to value. Each value is
 * preceded by its variant index in the schema's oneOf order, and the PHP type picks it.
 */
final class SettingsValues{
	public const FLOAT = 0;
	public const BOOL = 1;
	public const STRING = 2;
	public const STRING_LIST = 3;

	private function __construct(){}

	/**
	 * @phpstan-return array<string, float|bool|string|list<string>>
	 * @throws PacketDecodeException
	 */
	public static function read(ByteBufferReader $in) : array{
		$values = [];
		for($i = 0, $count = VarInt::readUnsignedInt($in); $i < $count; ++$i){
			$name = CommonTypes::getString($in);
			if(isset($values[$name])){
				throw new PacketDecodeException("Repeated setting value for key \"$name\"");
			}
			$values[$name] = match(VarInt::readUnsignedInt($in)){
				self::FLOAT => LE::readFloat($in),
				self::BOOL => CommonTypes::getBool($in),
				self::STRING => CommonTypes::getString($in),
				self::STRING_LIST => CommonTypes::readList($in, CommonTypes::getString(...)),
				default => throw new PacketDecodeException("Unknown SettingsValues variant"),
			};
		}
		return $values;
	}

	/**
	 * @phpstan-param array<string, float|bool|string|list<string>> $values
	 */
	public static function write(ByteBufferWriter $out, array $values) : void{
		VarInt::writeUnsignedInt($out, count($values));
		foreach($values as $name => $value){
			//PHP keeps a numeric-string key such as "1" as an int
			CommonTypes::putString($out, (string) $name);
			if(is_float($value)){
				VarInt::writeUnsignedInt($out, self::FLOAT);
				LE::writeFloat($out, $value);
			}elseif(is_bool($value)){
				VarInt::writeUnsignedInt($out, self::BOOL);
				CommonTypes::putBool($out, $value);
			}elseif(is_string($value)){
				VarInt::writeUnsignedInt($out, self::STRING);
				CommonTypes::putString($out, $value);
			}else{
				VarInt::writeUnsignedInt($out, self::STRING_LIST);
				CommonTypes::writeList($out, $value, CommonTypes::putString(...));
			}
		}
	}
}
