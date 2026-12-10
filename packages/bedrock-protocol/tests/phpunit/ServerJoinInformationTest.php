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

use PHPUnit\Framework\Attributes\TestWith;
use PHPUnit\Framework\TestCase;
use pmmp\encoding\ByteBufferReader;
use pmmp\encoding\ByteBufferWriter;
use pmmp\encoding\DataDecodeException;
use pocketmine\network\mcpe\protocol\types\ManagedChatJoinInfo;
use pocketmine\network\mcpe\protocol\types\PresenceInfo;
use pocketmine\network\mcpe\protocol\types\ServerJoinInformation;

final class ServerJoinInformationTest extends TestCase{

	private const BYTES = "\x00\x00\x01\x01\x01p\x01\x01\x00";

	public function testManagedChatIsAPresencePrefixedBlockAfterPresence() : void{
		$out = new ByteBufferWriter();
		(new ServerJoinInformation(null, null, new PresenceInfo("p"), new ManagedChatJoinInfo(true)))->write($out);
		self::assertSame(self::BYTES, $out->getData());
	}

	public function testEnabledIsAPlainBool() : void{
		$out = new ByteBufferWriter();
		(new ServerJoinInformation(null, null, null, new ManagedChatJoinInfo(false)))->write($out);
		self::assertSame("\x00\x00\x00\x01\x00\x00", $out->getData());
	}

	/**
	 * v1.27.0-preview.22's managedChatJoinInfo: GlobalChatEnabled (1) is a plain bool after Enabled (0).
	 */
	#[TestWith([true, false, "\x01\x00"])]
	#[TestWith([false, true, "\x00\x01"])]
	#[TestWith([true, true, "\x01\x01"])]
	#[TestWith([false, false, "\x00\x00"])]
	public function testGlobalChatEnabledIsAPlainBoolAfterEnabled(bool $enabled, bool $globalChatEnabled, string $bytes) : void{
		$out = new ByteBufferWriter();
		(new ManagedChatJoinInfo($enabled, $globalChatEnabled))->write($out);
		self::assertSame($bytes, $out->getData());

		$in = new ByteBufferReader($bytes);
		$decoded = ManagedChatJoinInfo::read($in);
		self::assertSame($enabled, $decoded->isEnabled());
		self::assertSame($globalChatEnabled, $decoded->isGlobalChatEnabled());
		self::assertSame(0, $in->getUnreadLength());
	}

	public function testDecodeRejectsMissingGlobalChatEnabled() : void{
		$this->expectException(DataDecodeException::class);
		ManagedChatJoinInfo::read(new ByteBufferReader("\x01"));
	}

	public function testManagedChatAbsent() : void{
		$out = new ByteBufferWriter();
		(new ServerJoinInformation(null, null, null))->write($out);
		self::assertSame("\x00\x00\x00\x00", $out->getData());
	}

	public function testDecode() : void{
		$decoded = ServerJoinInformation::read(new ByteBufferReader(self::BYTES));
		self::assertSame("p", $decoded->getPresenceInfo()?->getRichPresenceId());
		self::assertTrue($decoded->getManagedChatJoinInfo()?->isEnabled());
		self::assertFalse($decoded->getManagedChatJoinInfo()?->isGlobalChatEnabled());
	}
}
