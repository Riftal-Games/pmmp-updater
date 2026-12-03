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
use pocketmine\network\mcpe\protocol\types\ShiftCollection;

final class ClientboundShiftCollectionsPacketTest extends TestCase{

	//The second collection has no steps, so an empty Steps list is a count of 0 and nothing after it
	private const BYTES = "\xf1\x02\x02"
		. "\x03sky\x03\x01a\x01b\x02cd"
		. "\x04moon\x00";

	/**
	 * @phpstan-return list<ShiftCollection>
	 */
	private static function collections() : array{
		return [
			new ShiftCollection("sky", ["a", "b", "cd"]),
			new ShiftCollection("moon", []),
		];
	}

	public function testEncode() : void{
		$out = new ByteBufferWriter();
		ClientboundShiftCollectionsPacket::create(self::collections())->encode($out);
		self::assertSame(self::BYTES, $out->getData());
	}

	public function testDecode() : void{
		$decoded = PacketPool::getInstance()->getPacketById(369);
		self::assertInstanceOf(ClientboundShiftCollectionsPacket::class, $decoded);

		$in = new ByteBufferReader(self::BYTES);
		$decoded->decode($in);
		self::assertSame(0, $in->getUnreadLength());

		self::assertCount(2, $decoded->getCollections());
		[$sky, $moon] = $decoded->getCollections();
		self::assertSame("sky", $sky->getCollectionName());
		self::assertSame(["a", "b", "cd"], $sky->getSteps());
		self::assertSame("moon", $moon->getCollectionName());
		self::assertSame([], $moon->getSteps());

		$out = new ByteBufferWriter();
		$decoded->encode($out);
		self::assertSame(self::BYTES, $out->getData());
	}

	public function testNoCollections() : void{
		$bytes = "\xf1\x02\x00";
		$out = new ByteBufferWriter();
		ClientboundShiftCollectionsPacket::create([])->encode($out);
		self::assertSame($bytes, $out->getData());

		$decoded = new ClientboundShiftCollectionsPacket();
		$in = new ByteBufferReader($bytes);
		$decoded->decode($in);
		self::assertSame(0, $in->getUnreadLength());
		self::assertSame([], $decoded->getCollections());
	}
}
