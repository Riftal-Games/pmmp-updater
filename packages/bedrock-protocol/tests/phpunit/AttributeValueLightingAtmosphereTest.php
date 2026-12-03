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

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use pmmp\encoding\ByteBufferReader;
use pmmp\encoding\ByteBufferWriter;
use pocketmine\color\Color;
use pocketmine\network\mcpe\protocol\types\AttributeEnvironmentConstant;
use pocketmine\network\mcpe\protocol\types\AttributeValue;
use pocketmine\network\mcpe\protocol\types\AttributeValueAtmosphere;
use pocketmine\network\mcpe\protocol\types\AttributeValueColorRGB;
use pocketmine\network\mcpe\protocol\types\AttributeValueColorRGBArray;
use pocketmine\network\mcpe\protocol\types\AttributeValueColorRGBString;
use pocketmine\network\mcpe\protocol\types\AttributeValueLighting;
use function pack;
use function str_repeat;

final class AttributeValueLightingAtmosphereTest extends TestCase{

	private const NONE = "\x00";
	private const OVERRIDE = "\x08override";
	private const ALPHA_BLEND = "\x0balpha_blend";
	private const RGB_STRING = "\x00\x07#ff8000";
	private const RGB_ARRAY = "\x01\x01\x00\x00\x00\x02\x00\x00\x00\x03\x00\x00\x00";

	private static function some(string $bytes) : string{
		return "\x01" . $bytes;
	}

	private static function f(float $value) : string{
		return self::some(pack("g", $value));
	}

	private static function rgbString() : AttributeValueColorRGBString{
		return new AttributeValueColorRGBString("#ff8000");
	}

	private static function rgbArray() : AttributeValueColorRGBArray{
		return new AttributeValueColorRGBArray(new Color(1, 2, 3));
	}

	private static function encode(AttributeValue $value) : string{
		$out = new ByteBufferWriter();
		(new AttributeEnvironmentConstant($value))->write($out);
		return $out->getData();
	}

	private static function decode(string $bytes) : AttributeValue{
		$in = new ByteBufferReader($bytes);
		$value = AttributeValue::read($in);
		self::assertSame(0, $in->getUnreadLength());
		return $value;
	}

	/**
	 * @return \Generator<string, array{AttributeValue, string}>
	 */
	public static function valuesProvider() : \Generator{
		yield "lighting, all absent" => [
			new AttributeValueLighting(null, null, null, null, null, null, null, null, null, null, null, AttributeValueLighting::OPERATION_OVERRIDE),
			"\x04" . str_repeat(self::NONE, 11) . self::OVERRIDE,
		];
		yield "lighting, all present" => [
			new AttributeValueLighting(1.0, self::rgbString(), 2.0, self::rgbArray(), 3.0, 4.0, self::rgbString(), 5.0, 6.0, self::rgbArray(), 7.0, AttributeValueLighting::OPERATION_ALPHA_BLEND),
			"\x04"
				. self::f(1.0) . self::some(self::RGB_STRING)
				. self::f(2.0) . self::some(self::RGB_ARRAY)
				. self::f(3.0)
				. self::f(4.0) . self::some(self::RGB_STRING)
				. self::f(5.0)
				. self::f(6.0) . self::some(self::RGB_ARRAY)
				. self::f(7.0)
				. self::ALPHA_BLEND,
		];
		yield "lighting, mixed" => [
			new AttributeValueLighting(null, self::rgbArray(), 0.5, null, null, null, null, null, null, null, 2.0, AttributeValueLighting::OPERATION_OVERRIDE),
			"\x04" . self::NONE . self::some(self::RGB_ARRAY) . "\x01\x00\x00\x00\x3f"
				. str_repeat(self::NONE, 7) . "\x01\x00\x00\x00\x40"
				. self::OVERRIDE,
		];
		yield "atmosphere, all absent" => [
			new AttributeValueAtmosphere(null, null, null, null, null, null, null, null, null, null, AttributeValueAtmosphere::OPERATION_OVERRIDE),
			"\x05" . str_repeat(self::NONE, 10) . self::OVERRIDE,
		];
		yield "atmosphere, all present" => [
			new AttributeValueAtmosphere(self::rgbString(), self::rgbArray(), 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, AttributeValueAtmosphere::OPERATION_ALPHA_BLEND),
			"\x05" . self::some(self::RGB_STRING) . self::some(self::RGB_ARRAY)
				. self::f(1.0) . self::f(2.0) . self::f(3.0) . self::f(4.0)
				. self::f(5.0) . self::f(6.0) . self::f(7.0) . self::f(8.0)
				. self::ALPHA_BLEND,
		];
		yield "atmosphere, mixed" => [
			new AttributeValueAtmosphere(null, self::rgbString(), 0.5, null, null, null, null, null, null, 2.0, AttributeValueAtmosphere::OPERATION_OVERRIDE),
			"\x05" . self::NONE . self::some(self::RGB_STRING) . "\x01\x00\x00\x00\x3f"
				. str_repeat(self::NONE, 6) . "\x01\x00\x00\x00\x40"
				. self::OVERRIDE,
		];
	}

	#[DataProvider('valuesProvider')]
	public function testEncode(AttributeValue $value, string $bytes) : void{
		self::assertSame($bytes, self::encode($value));
	}

	#[DataProvider('valuesProvider')]
	public function testDecode(AttributeValue $value, string $bytes) : void{
		$decoded = self::decode($bytes);
		self::assertEquals($value, $decoded);
		self::assertSame($bytes, self::encode($decoded));
	}

	/**
	 * @return \Generator<string, array{AttributeValueColorRGB, string}>
	 */
	public static function colorProvider() : \Generator{
		yield "string" => [self::rgbString(), self::RGB_STRING];
		yield "three ints" => [self::rgbArray(), self::RGB_ARRAY];
	}

	#[DataProvider('colorProvider')]
	public function testColorBothWays(AttributeValueColorRGB $color, string $bytes) : void{
		$out = new ByteBufferWriter();
		$color->write($out);
		self::assertSame($bytes, $out->getData());

		$in = new ByteBufferReader($bytes);
		self::assertEquals($color, AttributeValueColorRGB::read($in));
		self::assertSame(0, $in->getUnreadLength());
	}

	public function testRejectsVariantSix() : void{
		$this->expectException(PacketDecodeException::class);
		AttributeValue::read(new ByteBufferReader("\x06" . str_repeat(self::NONE, 11) . self::OVERRIDE));
	}

	public function testRejectsUnknownColorIndex() : void{
		$this->expectException(PacketDecodeException::class);
		AttributeValue::read(new ByteBufferReader("\x04" . self::NONE . "\x01\x02\x01\x00\x00\x00\x02\x00\x00\x00\x03\x00\x00\x00" . str_repeat(self::NONE, 9) . self::OVERRIDE));
	}
}
