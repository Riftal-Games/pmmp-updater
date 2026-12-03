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

namespace pocketmine\network\mcpe\protocol;

use PHPUnit\Framework\TestCase;
use pmmp\encoding\ByteBufferReader;
use pmmp\encoding\ByteBufferWriter;
use pocketmine\network\mcpe\protocol\types\resourcepacks\ResourcePackInfoEntry;
use Ramsey\Uuid\Uuid;
use function chr;
use function substr;

final class ResourcePackInfoEntryTest extends TestCase{

	private const PACK_ID = "00112233-4455-6677-8899-aabbccddeeff";

	private static function bytes(bool $isPremiumPack) : string{
		return "\x77\x66\x55\x44\x33\x22\x11\x00\xff\xee\xdd\xcc\xbb\xaa\x99\x88"
			. "\x051.0.0"
			. "\x00\x04\x00\x00\x00\x00\x00\x00"
			. "\x01k\x00\x01c"
			. "\x01\x00\x01"
			. chr($isPremiumPack ? 1 : 0)
			. "\x01u";
	}

	private static function entry(bool $isPremiumPack) : ResourcePackInfoEntry{
		return new ResourcePackInfoEntry(Uuid::fromString(self::PACK_ID), "1.0.0", 1024, "k", "", "c", true, false, true, $isPremiumPack, "u");
	}

	public function testPremiumFlagFollowsRayTracingBeforeCdnUrl() : void{
		foreach([true, false] as $isPremiumPack){
			$out = new ByteBufferWriter();
			self::entry($isPremiumPack)->write($out);
			self::assertSame(self::bytes($isPremiumPack), $out->getData());
		}
	}

	public function testDecodeReadsThePremiumFlag() : void{
		foreach([true, false] as $isPremiumPack){
			$decoded = ResourcePackInfoEntry::read(new ByteBufferReader(self::bytes($isPremiumPack)));
			self::assertSame(self::PACK_ID, $decoded->getPackId()->toString());
			self::assertTrue($decoded->isRtxCapable());
			self::assertSame($isPremiumPack, $decoded->isPremiumPack());
			self::assertSame("u", $decoded->getCdnUrl());
		}
	}

	public function testSevenArgumentConstructorSendsNotPremium() : void{
		$entry = new ResourcePackInfoEntry(Uuid::fromString(self::PACK_ID), "1.0.0", 1024, "k", "", "c", false);
		self::assertFalse($entry->isPremiumPack());
		self::assertSame("", $entry->getCdnUrl());

		$out = new ByteBufferWriter();
		$entry->write($out);
		self::assertSame("\x00\x00\x00\x00\x00", substr($out->getData(), -5));
	}
}
