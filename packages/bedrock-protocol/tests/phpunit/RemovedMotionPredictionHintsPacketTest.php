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
use pmmp\encoding\VarInt;
use pocketmine\network\mcpe\protocol\serializer\PacketBatch;

/**
 * Mojang's 1.27.0 protocol assigns ID 157 to no packet (developer note
 * r27u0/us_1695935), so the pool must decode it as unknown.
 */
final class RemovedMotionPredictionHintsPacketTest extends TestCase{

	private const REMOVED_ID = 157;

	private static function header(int $id) : string{
		$out = new ByteBufferWriter();
		VarInt::writeUnsignedInt($out, $id);
		return $out->getData();
	}

	public function testPoolHasNoPacket() : void{
		$pool = PacketPool::getInstance();
		self::assertNull($pool->getPacketById(self::REMOVED_ID));
		self::assertNull($pool->getPacket(self::header(self::REMOVED_ID)));
	}

	public function testBatchDecodeFails() : void{
		$out = new ByteBufferWriter();
		PacketBatch::encodeRaw($out, [self::header(self::REMOVED_ID)]);

		$this->expectException(PacketDecodeException::class);
		$this->expectExceptionMessage("Unknown packet 0 in batch");
		foreach(PacketBatch::decodePackets(new ByteBufferReader($out->getData()), PacketPool::getInstance()) as $packet){
			self::fail("ID " . self::REMOVED_ID . " decoded as " . $packet->getName());
		}
	}

	public function testNeighboursStillRegistered() : void{
		$pool = PacketPool::getInstance();
		self::assertInstanceOf(PacketViolationWarningPacket::class, $pool->getPacketById(156));
		self::assertInstanceOf(AnimateEntityPacket::class, $pool->getPacketById(158));
	}
}
