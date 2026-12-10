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
use function str_repeat;

/**
 * Mojang's bedrock-protocol-docs v1.26.70, protocol 2259: CameraInstructionPacket.json is
 * packet 300, and CameraInstruction.json lists Set, Clear, Fade, Target, RemoveTarget,
 * FieldOfView, Spline, AttachToEntity and DetachFromEntity at ordinals 0 to 8 with none
 * required, so each is a presence byte followed by its value when present. Clear,
 * RemoveTarget and DetachFromEntity are booleans, and AttachToEntity's one field, Entity
 * Actor ID, is an int64.
 */
final class CameraInstructionPacketTest extends TestCase{

	private const HEADER = "\xac\x02";
	private const ABSENT = "\x00";
	private const PRESENT_TRUE = "\x01\x01";

	private const CLEAR = self::HEADER . self::ABSENT . self::PRESENT_TRUE . "\x00\x00\x00\x00\x00\x00\x00";

	private static function encode(DataPacket $packet) : string{
		$out = new ByteBufferWriter();
		$packet->encode($out);
		return $out->getData();
	}

	/**
	 * @param int $ordinal the field's x-ordinal-index
	 * @param string $value the field's bytes after its presence byte
	 */
	private static function only(int $ordinal, string $value) : string{
		return self::HEADER . str_repeat(self::ABSENT, $ordinal) . "\x01" . $value . str_repeat(self::ABSENT, 8 - $ordinal);
	}

	public function testClearIsTheSecondFieldAndTheOnlyOnePresent() : void{
		self::assertSame(self::CLEAR, self::encode(CameraInstructionPacket::create(null, true, null, null, null, null, null, null, null)));
		self::assertSame(self::only(1, "\x01"), self::CLEAR);
	}

	public function testClearDecodes() : void{
		$decoded = new CameraInstructionPacket();
		$decoded->decode(new ByteBufferReader(self::CLEAR));
		self::assertTrue($decoded->getClear());
		self::assertNull($decoded->getSet());
		self::assertNull($decoded->getFade());
		self::assertNull($decoded->getTarget());
		self::assertNull($decoded->getRemoveTarget());
		self::assertNull($decoded->getFieldOfView());
		self::assertNull($decoded->getSpline());
		self::assertNull($decoded->getAttachToEntity());
		self::assertNull($decoded->getDetachFromEntity());
	}

	public function testFalseClearIsPresent() : void{
		self::assertSame(self::only(1, "\x00"), self::encode(CameraInstructionPacket::create(null, false, null, null, null, null, null, null, null)));
	}

	public function testNoInstruction() : void{
		self::assertSame(self::HEADER . str_repeat(self::ABSENT, 9), self::encode(CameraInstructionPacket::create(null, null, null, null, null, null, null, null, null)));
	}

	public function testRemoveTargetIsTheFifthField() : void{
		self::assertSame(self::only(4, "\x01"), self::encode(CameraInstructionPacket::create(null, null, null, null, true, null, null, null, null)));
	}

	public function testAttachToEntityIsTheEighthFieldAsALittleEndianInt64() : void{
		self::assertSame(self::only(7, "\x02\x01\x00\x00\x00\x00\x00\x80"), self::encode(CameraInstructionPacket::create(null, null, null, null, null, null, null, (-1 << 63) | 0x0102, null)));
	}

	public function testDetachFromEntityIsTheLastField() : void{
		self::assertSame(self::only(8, "\x01"), self::encode(CameraInstructionPacket::create(null, null, null, null, null, null, null, null, true)));
	}
}
