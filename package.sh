#!/bin/bash
# 只打包 vsix（不安装）：CI 与 build.sh 共用。generator/ 是可选的生产端，不进插件包。
set -euo pipefail
cd "$(dirname "$0")"

read_json() { node -p "require('./package.json').$1"; }

NAME=$(read_json name)
VERSION=$(read_json version)
PUBLISHER=$(read_json publisher)
DISPLAY_NAME=$(read_json displayName)
DESCRIPTION=$(read_json description)
ENGINE=$(read_json "engines.vscode")
OUT="$NAME-$VERSION.vsix"

rm -rf .build
mkdir -p .build/extension
cp package.json extension.js lib.js README.md LICENSE .build/extension/

cat > .build/extension.vsixmanifest <<MANIFEST
<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="$NAME" Version="$VERSION" Publisher="$PUBLISHER" />
    <DisplayName>$DISPLAY_NAME</DisplayName>
    <Description xml:space="preserve">$DESCRIPTION</Description>
    <Tags>api,nestjs,axios,navigation</Tags>
    <Categories>Other</Categories>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="$ENGINE" />
    </Properties>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code"/>
  </Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
  </Assets>
</PackageManifest>
MANIFEST

cat > '.build/[Content_Types].xml' <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="vsixmanifest" ContentType="text/xml" />
  <Default Extension="json" ContentType="application/json" />
  <Default Extension="js" ContentType="application/javascript" />
  <Default Extension="md" ContentType="text/markdown" />
  <Default Extension="png" ContentType="image/png" />
</Types>
XML

(cd .build && zip -qr "../$OUT" extension.vsixmanifest '[Content_Types].xml' extension)
rm -rf .build
echo "$OUT"
