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
use pocketmine\network\mcpe\protocol\types\sound\MusicPlaybackFailureEntry;
use pocketmine\network\mcpe\protocol\types\sound\MusicPlaybackState;
use function array_column;
use function array_fill;
use function array_map;
use function chr;
use function str_repeat;
use function strlen;

final class MusicPlaybackPacketsTest extends TestCase{

	private const REQUEST_ID = 0x01020304;
	private const RESPONSE_BYTES = "\xeb\x02\x04\x03\x02\x01\x06online\x01m\x01c";
	private const FAILURE_BYTES = "\xed\x02\x02\x08notfound\x04gone\x07pending\x00";
	private const LOCAL_ENTRY = "\x05local\x00";

	private static function encode(DataPacket $packet) : string{
		$out = new ByteBufferWriter();
		$packet->encode($out);
		return $out->getData();
	}

	private static function failures(int $count) : string{
		return "\xed\x02" . chr($count) . str_repeat(self::LOCAL_ENTRY, $count);
	}

	public function testStateIsTheLowercasedLabelInSchemaOrder() : void{
		self::assertSame(
			["LOCAL" => "local", "ONLINE" => "online", "NOT_FOUND" => "notfound", "PENDING" => "pending"],
			array_column(MusicPlaybackState::cases(), "value", "name")
		);
		self::assertSame([0, 1, 2, 3], array_map(fn(MusicPlaybackState $s) => $s->toOrdinal(), MusicPlaybackState::cases()));
	}

	public function testResponseFieldsAreWrittenInOrdinalOrder() : void{
		$packet = ClientboundOnlineMusicPlaybackResponsePacket::create(self::REQUEST_ID, MusicPlaybackState::ONLINE, "m", "c");
		self::assertSame(self::RESPONSE_BYTES, self::encode($packet));
	}

	public function testResponseDecode() : void{
		$decoded = PacketPool::getInstance()->getPacketById(363);
		self::assertInstanceOf(ClientboundOnlineMusicPlaybackResponsePacket::class, $decoded);
		$decoded->decode(new ByteBufferReader(self::RESPONSE_BYTES));
		self::assertSame(self::REQUEST_ID, $decoded->getRequestId());
		self::assertSame(MusicPlaybackState::ONLINE, $decoded->getState());
		self::assertSame("m", $decoded->getSharedMetadata());
		self::assertSame("c", $decoded->getPlaybackContent());
	}

	#[TestWith(["local"])]
	#[TestWith(["online"])]
	#[TestWith(["notfound"])]
	#[TestWith(["pending"])]
	public function testResponseStateRoundTrip(string $name) : void{
		$bytes = "\xeb\x02\x00\x00\x00\x00" . chr(strlen($name)) . $name . "\x00\x00";
		self::assertSame($bytes, self::encode(ClientboundOnlineMusicPlaybackResponsePacket::create(0, MusicPlaybackState::from($name), "", "")));

		$decoded = new ClientboundOnlineMusicPlaybackResponsePacket();
		$decoded->decode(new ByteBufferReader($bytes));
		self::assertSame(MusicPlaybackState::from($name), $decoded->getState());
	}

	public function testResponseRejectsTheSchemaLabelCasing() : void{
		$this->expectException(PacketDecodeException::class);
		$this->expectExceptionMessage("Invalid raw case 'NotFound' for " . MusicPlaybackState::class);
		(new ClientboundOnlineMusicPlaybackResponsePacket())->decode(new ByteBufferReader("\xeb\x02\x00\x00\x00\x00\x08NotFound\x00\x00"));
	}

	public function testFailureFieldsAreWrittenInOrdinalOrder() : void{
		$packet = ClientboundMusicPlaybackFailurePacket::create([
			new MusicPlaybackFailureEntry(MusicPlaybackState::NOT_FOUND, "gone"),
			new MusicPlaybackFailureEntry(MusicPlaybackState::PENDING, ""),
		]);
		self::assertSame(self::FAILURE_BYTES, self::encode($packet));
	}

	public function testFailureDecode() : void{
		$decoded = PacketPool::getInstance()->getPacketById(365);
		self::assertInstanceOf(ClientboundMusicPlaybackFailurePacket::class, $decoded);
		$decoded->decode(new ByteBufferReader(self::FAILURE_BYTES));
		$failures = $decoded->getFailures();
		self::assertCount(2, $failures);
		self::assertSame(MusicPlaybackState::NOT_FOUND, $failures[0]->getState());
		self::assertSame("gone", $failures[0]->getDescription());
		self::assertSame(MusicPlaybackState::PENDING, $failures[1]->getState());
		self::assertSame("", $failures[1]->getDescription());
	}

	public function testFailureAcceptsTwentyEight() : void{
		$bytes = self::failures(28);
		self::assertSame($bytes, self::encode(ClientboundMusicPlaybackFailurePacket::create(array_fill(0, 28, new MusicPlaybackFailureEntry(MusicPlaybackState::LOCAL, "")))));

		$decoded = new ClientboundMusicPlaybackFailurePacket();
		$decoded->decode(new ByteBufferReader($bytes));
		self::assertCount(28, $decoded->getFailures());
	}

	public function testFailureRejectsTwentyNine() : void{
		$this->expectException(PacketDecodeException::class);
		$this->expectExceptionMessage("Expected at most 28 failures, got 29");
		(new ClientboundMusicPlaybackFailurePacket())->decode(new ByteBufferReader(self::failures(29)));
	}

	public function testFailureRejectsAnUnknownState() : void{
		$this->expectException(PacketDecodeException::class);
		$this->expectExceptionMessage("Invalid raw case 'Local' for " . MusicPlaybackState::class);
		(new ClientboundMusicPlaybackFailurePacket())->decode(new ByteBufferReader("\xed\x02\x01\x05Local\x00"));
	}
}
