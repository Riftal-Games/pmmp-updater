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

use pmmp\encoding\ByteBufferReader;
use pmmp\encoding\ByteBufferWriter;
use pmmp\encoding\VarInt;
use pocketmine\network\mcpe\protocol\types\sound\MusicPlaybackFailureEntry;
use function count;

final class ClientboundMusicPlaybackFailurePacket extends DataPacket implements ClientboundPacket{
	public const NETWORK_ID = ProtocolInfo::CLIENTBOUND_MUSIC_PLAYBACK_FAILURE_PACKET;

	public const MAX_FAILURES = 28;

	/** @var MusicPlaybackFailureEntry[] */
	private array $failures;

	/**
	 * @generate-create-func
	 * @param MusicPlaybackFailureEntry[] $failures
	 */
	public static function create(array $failures) : self{
		$result = new self;
		$result->failures = $failures;
		return $result;
	}

	/**
	 * @return MusicPlaybackFailureEntry[]
	 */
	public function getFailures() : array{
		return $this->failures;
	}

	protected function decodePayload(ByteBufferReader $in) : void{
		$count = VarInt::readUnsignedInt($in);
		if($count > self::MAX_FAILURES){
			throw new PacketDecodeException("Expected at most " . self::MAX_FAILURES . " failures, got " . $count);
		}
		$this->failures = [];
		for($i = 0; $i < $count; ++$i){
			$this->failures[] = MusicPlaybackFailureEntry::read($in);
		}
	}

	protected function encodePayload(ByteBufferWriter $out) : void{
		VarInt::writeUnsignedInt($out, count($this->failures));
		foreach($this->failures as $failure){
			$failure->write($out);
		}
	}

	public function handle(PacketHandlerInterface $handler) : bool{
		return $handler->handleClientboundMusicPlaybackFailure($this);
	}
}
