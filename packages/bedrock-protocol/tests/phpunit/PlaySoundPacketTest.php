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
use pocketmine\network\mcpe\protocol\types\sound\AudioContentPlaybackType;
use function array_map;

final class PlaySoundPacketTest extends TestCase{

	private const PAYLOAD_HEAD = "\x01s\x00\x00\x00\x00\x00\x80\x3f\x00\x00\x80\x3f\x00\x00\x00";
	private const BYTES = "\x56" . self::PAYLOAD_HEAD . "\x01\x00\x00\x80\x3e\x01\x00\x00\x00\x3f\x00";

	private const ACTOR_RUNTIME_ID = 1 << 40;
	private const ATTACH_BYTES = "\x01\x80\x80\x80\x80\x80\x20";

	private static function packet(?float $playbackPositionSeconds, ?float $startDelaySeconds, ?int $attachToActorRuntimeId = null) : PlaySoundPacket{
		return PlaySoundPacket::create("s", 0, 0, 0, 1, 1, 0, false, null, $playbackPositionSeconds, $startDelaySeconds, $attachToActorRuntimeId);
	}

	private static function encode(DataPacket $packet) : string{
		$out = new ByteBufferWriter();
		$packet->encode($out);
		return $out->getData();
	}

	public function testStartDelayFollowsPlaybackPosition() : void{
		self::assertSame(self::BYTES, self::encode(self::packet(0.25, 0.5)));
	}

	public function testZeroStartDelayIsPresent() : void{
		self::assertSame("\x56" . self::PAYLOAD_HEAD . "\x00\x01\x00\x00\x00\x00\x00", self::encode(self::packet(null, 0.0)));
	}

	public function testStartDelayAbsent() : void{
		self::assertSame("\x56" . self::PAYLOAD_HEAD . "\x00\x00\x00", self::encode(self::packet(null, null)));
	}

	public function testDecode() : void{
		$decoded = new PlaySoundPacket();
		$decoded->decode(new ByteBufferReader(self::BYTES));
		self::assertSame(0.25, $decoded->playbackPositionSeconds);
		self::assertSame(0.5, $decoded->startDelaySeconds);
	}

	public function testAttachOptionsFollowStartDelayAsAnUnsignedVarLong() : void{
		$bytes = "\x56" . self::PAYLOAD_HEAD . "\x00\x00" . self::ATTACH_BYTES;
		self::assertSame($bytes, self::encode(self::packet(null, null, self::ACTOR_RUNTIME_ID)));

		$decoded = new PlaySoundPacket();
		$decoded->decode(new ByteBufferReader($bytes));
		self::assertSame(self::ACTOR_RUNTIME_ID, $decoded->attachToActorRuntimeId);

		$decoded->decode(new ByteBufferReader(self::BYTES));
		self::assertNull($decoded->attachToActorRuntimeId);
	}

	public function testAudioContentConcurrentMusicName() : void{
		$bytes = "\xe7\x02\x01m\x01c\x0fconcurrentmusic" . self::PAYLOAD_HEAD . "\x00\x01\x00\x00\x00\x3f\x00\x00\x00\x00\x00";
		$packet = ClientboundPlayAudioContentPacket::create("m", "c", AudioContentPlaybackType::CONCURRENT_MUSIC, self::packet(null, 0.5), 0.0);
		self::assertSame($bytes, self::encode($packet));

		$decoded = new ClientboundPlayAudioContentPacket();
		$decoded->decode(new ByteBufferReader($bytes));
		self::assertSame(AudioContentPlaybackType::CONCURRENT_MUSIC, $decoded->getPlaybackType());
		self::assertSame(0.5, $decoded->getPlaySound()->startDelaySeconds);
		self::assertSame(0.0, $decoded->getFadeOutSeconds());
	}

	public function testAudioContentCarriesAttachOptions() : void{
		$bytes = "\xe7\x02\x01m\x01c\x05music" . self::PAYLOAD_HEAD . "\x00\x00" . self::ATTACH_BYTES . "\x00\x00\x00\x00";
		$packet = ClientboundPlayAudioContentPacket::create("m", "c", AudioContentPlaybackType::MUSIC, self::packet(null, null, self::ACTOR_RUNTIME_ID), 0.0);
		self::assertSame($bytes, self::encode($packet));

		$decoded = new ClientboundPlayAudioContentPacket();
		$decoded->decode(new ByteBufferReader($bytes));
		self::assertSame(self::ACTOR_RUNTIME_ID, $decoded->getPlaySound()->attachToActorRuntimeId);
	}

	public function testAudioContentFadeOutFollowsThePlaySoundPayload() : void{
		$bytes = "\xe7\x02\x01m\x01c\x05music" . self::PAYLOAD_HEAD . "\x01\x00\x00\x80\x3e\x00" . self::ATTACH_BYTES . "\x00\x00\xc0\x3f";
		$packet = ClientboundPlayAudioContentPacket::create("m", "c", AudioContentPlaybackType::MUSIC, self::packet(0.25, null, self::ACTOR_RUNTIME_ID), 1.5);
		self::assertSame($bytes, self::encode($packet));

		$decoded = new ClientboundPlayAudioContentPacket();
		$decoded->decode(new ByteBufferReader($bytes));
		self::assertSame(0.25, $decoded->getPlaySound()->playbackPositionSeconds);
		self::assertNull($decoded->getPlaySound()->startDelaySeconds);
		self::assertSame(self::ACTOR_RUNTIME_ID, $decoded->getPlaySound()->attachToActorRuntimeId);
		self::assertSame(1.5, $decoded->getFadeOutSeconds());
	}

	public function testAudioContentPlaybackTypeIsTheLowercasedLabel() : void{
		self::assertSame(["music", "sound", "concurrentmusic"], array_map(fn(AudioContentPlaybackType $t) => $t->value, AudioContentPlaybackType::cases()));

		$this->expectException(PacketDecodeException::class);
		AudioContentPlaybackType::fromPacket("ConcurrentMusic");
	}
}
