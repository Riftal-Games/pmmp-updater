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
use pocketmine\network\mcpe\protocol\types\TextureShiftAction;

final class ClientboundTextureShiftPacketTest extends TestCase{

	//To Step is followed directly by the two lengths, 300 and 1200 as unsigned varlongs, then Enabled
	private const BYTES = "\xd0\x02\x02"
		. "\x03sky\x01a\x01b"
		. "\xac\x02\xb0\x09\x01";

	public function testEncode() : void{
		$out = new ByteBufferWriter();
		ClientboundTextureShiftPacket::create(TextureShiftAction::START, "sky", "a", "b", 300, 1200, true)->encode($out);
		self::assertSame(self::BYTES, $out->getData());
	}

	public function testDecode() : void{
		$decoded = PacketPool::getInstance()->getPacketById(336);
		self::assertInstanceOf(ClientboundTextureShiftPacket::class, $decoded);

		$in = new ByteBufferReader(self::BYTES);
		$decoded->decode($in);
		self::assertSame(0, $in->getUnreadLength());

		self::assertSame(TextureShiftAction::START, $decoded->getActionId());
		self::assertSame(["sky", "a", "b"], [$decoded->getCollectionName(), $decoded->getFromStep(), $decoded->getToStep()]);
		self::assertSame([300, 1200], [$decoded->getCurrentLengthTicks(), $decoded->getTotalLengthTicks()]);
		self::assertTrue($decoded->isEnabled());

		$out = new ByteBufferWriter();
		$decoded->encode($out);
		self::assertSame(self::BYTES, $out->getData());
	}
}
