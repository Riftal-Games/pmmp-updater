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
use pocketmine\network\mcpe\protocol\types\resourcepacks\settings\DropdownOption;
use pocketmine\network\mcpe\protocol\types\resourcepacks\settings\DropdownSetting;
use pocketmine\network\mcpe\protocol\types\resourcepacks\settings\LabelSetting;
use pocketmine\network\mcpe\protocol\types\resourcepacks\settings\MultiSelectSetting;
use pocketmine\network\mcpe\protocol\types\resourcepacks\settings\SettingDefinition;
use pocketmine\network\mcpe\protocol\types\resourcepacks\settings\SettingType;
use pocketmine\network\mcpe\protocol\types\resourcepacks\settings\SliderSetting;
use pocketmine\network\mcpe\protocol\types\resourcepacks\settings\ToggleSetting;
use function array_column;
use function array_fill;
use function array_map;
use function chr;
use function str_repeat;

final class PackSettingDefinitionTest extends TestCase{

	private const OPTION_A = "\x01a\x01A";
	private const OPTION_B = "\x01b\x01B";

	private static function encode(SettingDefinition $setting) : string{
		$out = new ByteBufferWriter();
		$setting->write($out);
		return $out->getData();
	}

	private static function decode(string $bytes) : SettingDefinition{
		$in = new ByteBufferReader($bytes);
		$setting = SettingDefinition::read($in);
		self::assertSame(0, $in->getUnreadLength());
		return $setting;
	}

	private static function dropdown(int $options) : string{
		return "\x03\x08dropdown\x03p:d\x01D" . chr($options) . str_repeat(self::OPTION_A, $options) . "\x01a";
	}

	private static function multiSelect(int $options, int $defaults) : string{
		return "\x04\x0bmultiselect\x03p:m\x01M"
			. chr($options) . str_repeat(self::OPTION_A, $options)
			. chr($defaults) . str_repeat("\x01a", $defaults)
			. "\x00";
	}

	/**
	 * @return \Generator<string, array{SettingDefinition, string}>
	 */
	public static function settingsProvider() : \Generator{
		$options = [new DropdownOption("a", "A"), new DropdownOption("b", "B")];
		yield "label" => [new LabelSetting("hi"), "\x00\x05label\x02hi"];
		yield "slider" => [
			new SliderSetting("p:s", "S", 0.0, 10.0, 0.5, 2.5),
			"\x01\x06slider\x03p:s\x01S\x00\x00\x00\x00\x00\x00\x20\x41\x00\x00\x00\x3f\x00\x00\x20\x40",
		];
		yield "toggle" => [new ToggleSetting("p:t", "T", true), "\x02\x06toggle\x03p:t\x01T\x01"];
		yield "dropdown" => [
			new DropdownSetting("p:d", "D", $options, "a"),
			"\x03\x08dropdown\x03p:d\x01D\x02" . self::OPTION_A . self::OPTION_B . "\x01a",
		];
		yield "multiselect" => [
			new MultiSelectSetting("p:m", "M", $options, ["a", "b"], ""),
			"\x04\x0bmultiselect\x03p:m\x01M\x02" . self::OPTION_A . self::OPTION_B . "\x02\x01a\x01b\x00",
		];
	}

	#[DataProvider('settingsProvider')]
	public function testEncode(SettingDefinition $setting, string $bytes) : void{
		self::assertSame($bytes, self::encode($setting));
	}

	#[DataProvider('settingsProvider')]
	public function testDecode(SettingDefinition $setting, string $bytes) : void{
		$decoded = self::decode($bytes);
		self::assertEquals($setting, $decoded);
		self::assertSame($bytes, self::encode($decoded));
	}

	public function testTypeIsTheLowercasedLabelInSchemaOrder() : void{
		self::assertSame(
			["LABEL" => "label", "SLIDER" => "slider", "TOGGLE" => "toggle", "DROPDOWN" => "dropdown", "MULTISELECT" => "multiselect"],
			array_column(SettingType::cases(), "value", "name")
		);
		self::assertSame([0, 1, 2, 3, 4], array_map(fn(SettingType $t) => $t->toOrdinal(), SettingType::cases()));
	}

	public function testDropdownAcceptsTwentyOptions() : void{
		$bytes = self::dropdown(20);
		self::assertSame($bytes, self::encode(new DropdownSetting("p:d", "D", array_fill(0, 20, new DropdownOption("a", "A")), "a")));
		$decoded = self::decode($bytes);
		self::assertInstanceOf(DropdownSetting::class, $decoded);
		self::assertCount(20, $decoded->getOptions());
	}

	public function testDropdownRejectsTwentyOneOptions() : void{
		$this->expectException(PacketDecodeException::class);
		$this->expectExceptionMessage("Expected at most 20 options, got 21");
		self::decode(self::dropdown(21));
	}

	public function testMultiSelectAcceptsTwentyOptionsAndTwentyDefaults() : void{
		$bytes = self::multiSelect(20, 20);
		self::assertSame($bytes, self::encode(new MultiSelectSetting("p:m", "M", array_fill(0, 20, new DropdownOption("a", "A")), array_fill(0, 20, "a"), "")));
		$decoded = self::decode($bytes);
		self::assertInstanceOf(MultiSelectSetting::class, $decoded);
		self::assertCount(20, $decoded->getOptions());
		self::assertCount(20, $decoded->getDefaults());
	}

	public function testMultiSelectRejectsTwentyOneOptions() : void{
		$this->expectException(PacketDecodeException::class);
		$this->expectExceptionMessage("Expected at most 20 options, got 21");
		self::decode(self::multiSelect(21, 0));
	}

	public function testMultiSelectRejectsTwentyOneDefaults() : void{
		$this->expectException(PacketDecodeException::class);
		$this->expectExceptionMessage("Expected at most 20 defaults, got 21");
		self::decode(self::multiSelect(2, 21));
	}

	public function testUnknownVariantIsRejected() : void{
		$this->expectException(PacketDecodeException::class);
		$this->expectExceptionMessage("Unknown SettingsDef variant");
		self::decode("\x05\x05label\x02hi");
	}

	public function testTypeMustMatchTheVariant() : void{
		$this->expectException(PacketDecodeException::class);
		$this->expectExceptionMessage("Expected setting type label, got slider");
		self::decode("\x00\x06slider\x02hi");
	}

	public function testTypeRejectsTheSchemaLabelCasing() : void{
		$this->expectException(PacketDecodeException::class);
		$this->expectExceptionMessage("Invalid raw case 'Label' for " . SettingType::class);
		self::decode("\x00\x05Label\x02hi");
	}
}
