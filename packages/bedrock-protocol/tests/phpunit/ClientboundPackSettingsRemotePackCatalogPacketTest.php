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
use pocketmine\network\mcpe\protocol\types\resourcepacks\settings\RemotePackSettingsLocalization;
use pocketmine\network\mcpe\protocol\types\resourcepacks\settings\RemotePackSettingsPack;
use pocketmine\network\mcpe\protocol\types\resourcepacks\settings\SettingsValues;
use pocketmine\network\mcpe\protocol\types\resourcepacks\settings\ToggleSetting;
use Ramsey\Uuid\Uuid;

final class ClientboundPackSettingsRemotePackCatalogPacketTest extends TestCase{

	private const UUID = "00112233-4455-6677-8899-aabbccddeeff";
	private const UUID_B = "ffeeddcc-bbaa-9988-7766-554433221100";

	private const SETTINGS_VALUES = "\x04"
		. "\x03p:f\x00\x00\x00\x20\x40"
		. "\x03p:b\x01\x01"
		. "\x03p:s\x02\x01x"
		. "\x03p:l\x03\x02\x01a\x01b";

	private const LOCALIZATION = "\x01k\x02\x05en_US\x02Hi\x05de_DE\x05Hallo";

	//IsMarketplaceItem, IsPlatformLocked and IsAddon are true, false, true in the first pack and
	//false, true, true in the second, so a swap of any two of the three changes the bytes
	private const BYTES = "\xf0\x02\x02"
		. "\x77\x66\x55\x44\x33\x22\x11\x00\xff\xee\xdd\xcc\xbb\xaa\x99\x88"
		. "\x051.0.0\x01c\x01N\x01D"
		. "\x01\x00\x01"
		. "\x01\x02\x06toggle\x03p:t\x01T\x01"
		. self::SETTINGS_VALUES
		. "\x01" . self::LOCALIZATION
		. "\x88\x99\xaa\xbb\xcc\xdd\xee\xff\x00\x11\x22\x33\x44\x55\x66\x77"
		. "\x052.0.0\x00\x01M\x00"
		. "\x00\x01\x01"
		. "\x00\x00\x00";

	private static function packB() : RemotePackSettingsPack{
		return new RemotePackSettingsPack(Uuid::fromString(self::UUID_B), "2.0.0", "", "M", "", false, true, true, [], [], []);
	}

	private static function pack() : RemotePackSettingsPack{
		return new RemotePackSettingsPack(
			Uuid::fromString(self::UUID),
			"1.0.0",
			"c",
			"N",
			"D",
			true,
			false,
			true,
			[new ToggleSetting("p:t", "T", true)],
			["p:f" => 2.5, "p:b" => true, "p:s" => "x", "p:l" => ["a", "b"]],
			[new RemotePackSettingsLocalization("k", ["en_US" => "Hi", "de_DE" => "Hallo"])]
		);
	}

	/**
	 * @phpstan-return array<string, float|bool|string|list<string>>
	 */
	private static function readValues(string $bytes) : array{
		$in = new ByteBufferReader($bytes);
		$values = SettingsValues::read($in);
		self::assertSame(0, $in->getUnreadLength());
		return $values;
	}

	/**
	 * @phpstan-param array<string, float|bool|string|list<string>> $values
	 */
	private static function writeValues(array $values) : string{
		$out = new ByteBufferWriter();
		SettingsValues::write($out, $values);
		return $out->getData();
	}

	public function testEncode() : void{
		$out = new ByteBufferWriter();
		ClientboundPackSettingsRemotePackCatalogPacket::create([self::pack(), self::packB()])->encode($out);
		self::assertSame(self::BYTES, $out->getData());
	}

	public function testDecode() : void{
		$decoded = PacketPool::getInstance()->getPacketById(368);
		self::assertInstanceOf(ClientboundPackSettingsRemotePackCatalogPacket::class, $decoded);

		$in = new ByteBufferReader(self::BYTES);
		$decoded->decode($in);
		self::assertSame(0, $in->getUnreadLength());

		self::assertCount(2, $decoded->getPacks());
		[$pack, $packB] = $decoded->getPacks();
		self::assertSame(self::UUID, $pack->getPackId()->toString());
		self::assertSame(["1.0.0", "c", "N", "D"], [$pack->getPackVersion(), $pack->getContentId(), $pack->getName(), $pack->getDescription()]);
		self::assertSame([true, false, true], [$pack->isMarketplaceItem(), $pack->isPlatformLocked(), $pack->isAddon()]);
		self::assertEquals([new ToggleSetting("p:t", "T", true)], $pack->getSettingsDef());
		self::assertSame(self::pack()->getSettingsValues(), $pack->getSettingsValues());
		self::assertEquals(self::pack()->getLocalizationKeys(), $pack->getLocalizationKeys());

		self::assertSame(self::UUID_B, $packB->getPackId()->toString());
		self::assertSame(["2.0.0", "", "M", ""], [$packB->getPackVersion(), $packB->getContentId(), $packB->getName(), $packB->getDescription()]);
		self::assertSame([false, true, true], [$packB->isMarketplaceItem(), $packB->isPlatformLocked(), $packB->isAddon()]);
		self::assertSame([[], [], []], [$packB->getSettingsDef(), $packB->getSettingsValues(), $packB->getLocalizationKeys()]);

		$out = new ByteBufferWriter();
		$decoded->encode($out);
		self::assertSame(self::BYTES, $out->getData());
	}

	/**
	 * @return \Generator<string, array{array<string, float|bool|string|list<string>>, string}>
	 */
	public static function settingsValuesProvider() : \Generator{
		yield "float" => [["k" => 2.5], "\x01\x01k\x00\x00\x00\x20\x40"];
		yield "bool" => [["k" => false], "\x01\x01k\x01\x00"];
		yield "string" => [["k" => "x"], "\x01\x01k\x02\x01x"];
		yield "string list" => [["k" => ["a", "b"]], "\x01\x01k\x03\x02\x01a\x01b"];
		yield "empty string list" => [["k" => []], "\x01\x01k\x03\x00"];
		yield "no values" => [[], "\x00"];
	}

	/**
	 * @phpstan-param array<string, float|bool|string|list<string>> $values
	 */
	#[DataProvider('settingsValuesProvider')]
	public function testSettingsValuesVariant(array $values, string $bytes) : void{
		self::assertSame($bytes, self::writeValues($values));
		self::assertSame($values, self::readValues($bytes));
	}

	public function testSettingsValuesNumericKeyRoundTrips() : void{
		$bytes = "\x01\x017\x01\x01";
		self::assertSame($bytes, self::writeValues(self::readValues($bytes)));
	}

	public function testSettingsValuesRejectUnknownVariant() : void{
		$this->expectException(PacketDecodeException::class);
		$this->expectExceptionMessage("Unknown SettingsValues variant");
		self::readValues("\x01\x01k\x04\x00");
	}

	public function testSettingsValuesRejectRepeatedKey() : void{
		$this->expectException(PacketDecodeException::class);
		$this->expectExceptionMessage("Repeated setting value for key \"k\"");
		self::readValues("\x02\x01k\x01\x01\x01k\x01\x00");
	}

	public function testLocalizedValuesRejectRepeatedKey() : void{
		$this->expectException(PacketDecodeException::class);
		$this->expectExceptionMessage("Repeated localized value for key \"en\"");
		RemotePackSettingsLocalization::read(new ByteBufferReader("\x01k\x02\x02en\x01a\x02en\x01b"));
	}

	public function testLocalizationRoundTrips() : void{
		$in = new ByteBufferReader(self::LOCALIZATION);
		$localization = RemotePackSettingsLocalization::read($in);
		self::assertSame(0, $in->getUnreadLength());
		self::assertSame("k", $localization->getLocKey());
		self::assertSame(["en_US" => "Hi", "de_DE" => "Hallo"], $localization->getLocalizedValues());

		$out = new ByteBufferWriter();
		$localization->write($out);
		self::assertSame(self::LOCALIZATION, $out->getData());
	}

	public function testLocalizationNumericKeyRoundTrips() : void{
		$bytes = "\x01k\x01\x017\x01v";
		$localization = RemotePackSettingsLocalization::read(new ByteBufferReader($bytes));

		$out = new ByteBufferWriter();
		$localization->write($out);
		self::assertSame($bytes, $out->getData());
	}
}
