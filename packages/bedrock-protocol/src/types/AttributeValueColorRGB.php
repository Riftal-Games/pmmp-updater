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

namespace pocketmine\network\mcpe\protocol\types;

use pmmp\encoding\ByteBufferReader;
use pmmp\encoding\ByteBufferWriter;
use pmmp\encoding\VarInt;
use pocketmine\network\mcpe\protocol\PacketDecodeException;

/**
 * Spec name: Color255RGB. Its oneOf has the same order as Color255RGBA's, so the variant
 * index uses AttributeValueColorType.
 *
 * @see AttributeValueLighting
 * @see AttributeValueAtmosphere
 */
abstract class AttributeValueColorRGB{

	abstract public function getTypeId() : int;

	abstract protected function writeValue(ByteBufferWriter $out) : void;

	public static function read(ByteBufferReader $in) : self{
		return match(VarInt::readUnsignedInt($in)){
			AttributeValueColorRGBString::ID => AttributeValueColorRGBString::read($in),
			AttributeValueColorRGBArray::ID => AttributeValueColorRGBArray::read($in),
			default => throw new PacketDecodeException("Unknown Color255RGB type"),
		};
	}

	public function write(ByteBufferWriter $out) : void{
		VarInt::writeUnsignedInt($out, $this->getTypeId());
		$this->writeValue($out);
	}
}
