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

namespace pocketmine\network\mcpe\protocol\types;

use pmmp\encoding\ByteBufferReader;
use pmmp\encoding\ByteBufferWriter;
use pmmp\encoding\LE;
use pocketmine\network\mcpe\protocol\serializer\CommonTypes;

/**
 * Spec name: LightingAttributeData. No field is required and none has a default, so each
 * is presence-prefixed.
 *
 * @see AttributeEnvironment
 */
final class AttributeValueLighting extends AttributeValue{
	public const ID = AttributeValueType::LIGHTING;

	public const OPERATION_OVERRIDE = "override";
	public const OPERATION_ALPHA_BLEND = "alpha_blend";

	public function __construct(
		private ?float $sunIlluminance,
		private ?AttributeValueColorRGB $sunColor,
		private ?float $moonIlluminance,
		private ?AttributeValueColorRGB $moonColor,
		private ?float $orbitalOffsetDegrees,
		private ?float $flashIlluminance,
		private ?AttributeValueColorRGB $flashColor,
		private ?float $emissiveDesaturation,
		private ?float $ambientIlluminance,
		private ?AttributeValueColorRGB $ambientColor,
		private ?float $skyIntensity,
		private string $operation,
	){}

	public function getTypeId() : int{
		return self::ID;
	}

	public function getSunIlluminance() : ?float{ return $this->sunIlluminance; }

	public function getSunColor() : ?AttributeValueColorRGB{ return $this->sunColor; }

	public function getMoonIlluminance() : ?float{ return $this->moonIlluminance; }

	public function getMoonColor() : ?AttributeValueColorRGB{ return $this->moonColor; }

	public function getOrbitalOffsetDegrees() : ?float{ return $this->orbitalOffsetDegrees; }

	public function getFlashIlluminance() : ?float{ return $this->flashIlluminance; }

	public function getFlashColor() : ?AttributeValueColorRGB{ return $this->flashColor; }

	public function getEmissiveDesaturation() : ?float{ return $this->emissiveDesaturation; }

	public function getAmbientIlluminance() : ?float{ return $this->ambientIlluminance; }

	public function getAmbientColor() : ?AttributeValueColorRGB{ return $this->ambientColor; }

	public function getSkyIntensity() : ?float{ return $this->skyIntensity; }

	public function getOperation() : string{ return $this->operation; }

	public static function read(ByteBufferReader $in) : self{
		$sunIlluminance = CommonTypes::readOptional($in, LE::readFloat(...));
		$sunColor = CommonTypes::readOptional($in, AttributeValueColorRGB::read(...));
		$moonIlluminance = CommonTypes::readOptional($in, LE::readFloat(...));
		$moonColor = CommonTypes::readOptional($in, AttributeValueColorRGB::read(...));
		$orbitalOffsetDegrees = CommonTypes::readOptional($in, LE::readFloat(...));
		$flashIlluminance = CommonTypes::readOptional($in, LE::readFloat(...));
		$flashColor = CommonTypes::readOptional($in, AttributeValueColorRGB::read(...));
		$emissiveDesaturation = CommonTypes::readOptional($in, LE::readFloat(...));
		$ambientIlluminance = CommonTypes::readOptional($in, LE::readFloat(...));
		$ambientColor = CommonTypes::readOptional($in, AttributeValueColorRGB::read(...));
		$skyIntensity = CommonTypes::readOptional($in, LE::readFloat(...));
		$operation = CommonTypes::getString($in);

		return new self(
			$sunIlluminance,
			$sunColor,
			$moonIlluminance,
			$moonColor,
			$orbitalOffsetDegrees,
			$flashIlluminance,
			$flashColor,
			$emissiveDesaturation,
			$ambientIlluminance,
			$ambientColor,
			$skyIntensity,
			$operation
		);
	}

	public function write(ByteBufferWriter $out) : void{
		$color = static fn(ByteBufferWriter $out, AttributeValueColorRGB $v) => $v->write($out);
		CommonTypes::writeOptional($out, $this->sunIlluminance, LE::writeFloat(...));
		CommonTypes::writeOptional($out, $this->sunColor, $color);
		CommonTypes::writeOptional($out, $this->moonIlluminance, LE::writeFloat(...));
		CommonTypes::writeOptional($out, $this->moonColor, $color);
		CommonTypes::writeOptional($out, $this->orbitalOffsetDegrees, LE::writeFloat(...));
		CommonTypes::writeOptional($out, $this->flashIlluminance, LE::writeFloat(...));
		CommonTypes::writeOptional($out, $this->flashColor, $color);
		CommonTypes::writeOptional($out, $this->emissiveDesaturation, LE::writeFloat(...));
		CommonTypes::writeOptional($out, $this->ambientIlluminance, LE::writeFloat(...));
		CommonTypes::writeOptional($out, $this->ambientColor, $color);
		CommonTypes::writeOptional($out, $this->skyIntensity, LE::writeFloat(...));
		CommonTypes::putString($out, $this->operation);
	}
}
