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
use function count;

final class DropdownOption{
	public const MAX_OPTIONS = 20;

	public function __construct(
		private readonly string $name,
		private readonly string $text
	){}

	public function getName() : string{ return $this->name; }

	public function getText() : string{ return $this->text; }

	public static function read(ByteBufferReader $in) : self{
		$name = CommonTypes::getString($in);
		$text = CommonTypes::getString($in);

		return new self($name, $text);
	}

	public function write(ByteBufferWriter $out) : void{
		CommonTypes::putString($out, $this->name);
		CommonTypes::putString($out, $this->text);
	}

	/**
	 * @return DropdownOption[]
	 * @phpstan-return list<DropdownOption>
	 * @throws PacketDecodeException
	 */
	public static function readOptions(ByteBufferReader $in) : array{
		$count = VarInt::readUnsignedInt($in);
		if($count > self::MAX_OPTIONS){
			throw new PacketDecodeException("Expected at most " . self::MAX_OPTIONS . " options, got " . $count);
		}
		$options = [];
		for($i = 0; $i < $count; ++$i){
			$options[] = self::read($in);
		}
		return $options;
	}

	/**
	 * @param DropdownOption[] $options
	 * @phpstan-param list<DropdownOption> $options
	 */
	public static function writeOptions(ByteBufferWriter $out, array $options) : void{
		VarInt::writeUnsignedInt($out, count($options));
		foreach($options as $option){
			$option->write($out);
		}
	}
}
