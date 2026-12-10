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
use function substr;

final class ResourcePackInfoEntryTest extends TestCase{

	private const PACK_ID = "00112233-4455-6677-8899-aabbccddeeff";

	/**
	 * v1.27.0-preview.22's PackInfoData has no premium flag: CDN URL follows Is Ray Tracing Capable directly.
	 */
	private const BYTES = "\x77\x66\x55\x44\x33\x22\x11\x00\xff\xee\xdd\xcc\xbb\xaa\x99\x88"
		. "\x051.0.0"
		. "\x00\x04\x00\x00\x00\x00\x00\x00"
		. "\x01k\x00\x01c"
		. "\x01\x00\x01"
		. "\x01u";

	private static function entry() : ResourcePackInfoEntry{
		return new ResourcePackInfoEntry(Uuid::fromString(self::PACK_ID), "1.0.0", 1024, "k", "", "c", true, false, true, "u");
	}

	public function testCdnUrlFollowsRayTracing() : void{
		$out = new ByteBufferWriter();
		self::entry()->write($out);
		self::assertSame(self::BYTES, $out->getData());
	}

	public function testDecodeReadsCdnUrlAfterRayTracing() : void{
		$in = new ByteBufferReader(self::BYTES);
		$decoded = ResourcePackInfoEntry::read($in);
		self::assertSame(self::PACK_ID, $decoded->getPackId()->toString());
		self::assertTrue($decoded->hasScripts());
		self::assertFalse($decoded->isAddonPack());
		self::assertTrue($decoded->isRtxCapable());
		self::assertSame("u", $decoded->getCdnUrl());
		self::assertSame(0, $in->getUnreadLength());
	}

	public function testSevenArgumentConstructorEndsWithEmptyCdnUrl() : void{
		$entry = new ResourcePackInfoEntry(Uuid::fromString(self::PACK_ID), "1.0.0", 1024, "k", "", "c", false);
		self::assertSame("", $entry->getCdnUrl());

		$out = new ByteBufferWriter();
		$entry->write($out);
		self::assertSame("\x00\x00\x00\x00", substr($out->getData(), -4));
	}
}
