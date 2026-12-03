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

namespace pocketmine\network\mcpe\protocol\types\resourcepacks\settings;

use pmmp\encoding\ByteBufferReader;
use pmmp\encoding\ByteBufferWriter;
use pocketmine\network\mcpe\protocol\serializer\CommonTypes;
use Ramsey\Uuid\UuidInterface;

final class RemotePackSettingsPack{

	/**
	 * @param SettingDefinition[]              $settingsDef
	 * @param RemotePackSettingsLocalization[] $localizationKeys
	 * @phpstan-param list<SettingDefinition>                       $settingsDef
	 * @phpstan-param array<string, float|bool|string|list<string>> $settingsValues
	 * @phpstan-param list<RemotePackSettingsLocalization>          $localizationKeys
	 */
	public function __construct(
		private readonly UuidInterface $packId,
		private readonly string $packVersion,
		private readonly string $contentId,
		private readonly string $name,
		private readonly string $description,
		private readonly bool $isMarketplaceItem,
		private readonly bool $isPlatformLocked,
		private readonly bool $isAddon,
		private readonly array $settingsDef,
		private readonly array $settingsValues,
		private readonly array $localizationKeys
	){}

	public function getPackId() : UuidInterface{ return $this->packId; }

	public function getPackVersion() : string{ return $this->packVersion; }

	public function getContentId() : string{ return $this->contentId; }

	public function getName() : string{ return $this->name; }

	public function getDescription() : string{ return $this->description; }

	public function isMarketplaceItem() : bool{ return $this->isMarketplaceItem; }

	public function isPlatformLocked() : bool{ return $this->isPlatformLocked; }

	public function isAddon() : bool{ return $this->isAddon; }

	/**
	 * @return SettingDefinition[]
	 * @phpstan-return list<SettingDefinition>
	 */
	public function getSettingsDef() : array{ return $this->settingsDef; }

	/**
	 * @phpstan-return array<string, float|bool|string|list<string>>
	 */
	public function getSettingsValues() : array{ return $this->settingsValues; }

	/**
	 * @return RemotePackSettingsLocalization[]
	 * @phpstan-return list<RemotePackSettingsLocalization>
	 */
	public function getLocalizationKeys() : array{ return $this->localizationKeys; }

	public static function read(ByteBufferReader $in) : self{
		$packId = CommonTypes::getUUID($in);
		$packVersion = CommonTypes::getString($in);
		$contentId = CommonTypes::getString($in);
		$name = CommonTypes::getString($in);
		$description = CommonTypes::getString($in);
		$isMarketplaceItem = CommonTypes::getBool($in);
		$isPlatformLocked = CommonTypes::getBool($in);
		$isAddon = CommonTypes::getBool($in);
		$settingsDef = CommonTypes::readList($in, SettingDefinition::read(...));
		$settingsValues = SettingsValues::read($in);
		$localizationKeys = CommonTypes::readList($in, RemotePackSettingsLocalization::read(...));

		return new self($packId, $packVersion, $contentId, $name, $description, $isMarketplaceItem, $isPlatformLocked, $isAddon, $settingsDef, $settingsValues, $localizationKeys);
	}

	public function write(ByteBufferWriter $out) : void{
		CommonTypes::putUUID($out, $this->packId);
		CommonTypes::putString($out, $this->packVersion);
		CommonTypes::putString($out, $this->contentId);
		CommonTypes::putString($out, $this->name);
		CommonTypes::putString($out, $this->description);
		CommonTypes::putBool($out, $this->isMarketplaceItem);
		CommonTypes::putBool($out, $this->isPlatformLocked);
		CommonTypes::putBool($out, $this->isAddon);
		CommonTypes::writeList($out, $this->settingsDef, static fn(ByteBufferWriter $out, SettingDefinition $setting) => $setting->write($out));
		SettingsValues::write($out, $this->settingsValues);
		CommonTypes::writeList($out, $this->localizationKeys, static fn(ByteBufferWriter $out, RemotePackSettingsLocalization $localization) => $localization->write($out));
	}
}
