#!/usr/bin/env bash
set -euo pipefail

export KC_SOURCE_REVISION="$GITHUB_SHA"
export KC_SOURCE_URL="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY"
prefix="ghcr.io/${GITHUB_REPOSITORY_OWNER,,}"
version=latest
if [[ "$GITHUB_REF" == refs/tags/v* ]]; then
  version="$GITHUB_REF_NAME"
  [[ $version =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.-]+)?$ ]]
fi
export KC_PACKAGE_STAGING_TAG="candidate-$GITHUB_SHA-$version"
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
jq -e --arg sha "$GITHUB_SHA" '.commit_ref == $sha and .add_workload == "true"' dist/version.json
test -s dist/index.html
test -s dist/kube/index.html

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export KC_PACKAGE_REGISTRY_CONFIG="$work/registry.json"
(umask 077; jq -n --arg registry "$prefix" \
  '{registry:$registry,scheme:"https",username:env.GITHUB_ACTOR,password:env.GHCR_TOKEN}' > "$KC_PACKAGE_REGISTRY_CONFIG")
unset GHCR_TOKEN
mkdir "$work/kc-console"
cp -a dist/. "$work/kc-console/"
tar -cf "$work/console.tar" -C "$work" kc-console

caddy=2.10.2
base="https://github.com/caddyserver/caddy/releases/download/v$caddy"
curl -fsSL --retry 4 "$base/caddy_${caddy}_checksums.txt" -o "$work/checksums"
for arch in amd64 arm64; do
  root="$work/$arch/console/$version/$arch"
  mkdir -p "$root"
  file="caddy_${caddy}_linux_$arch.tar.gz"
  curl -fsSL --retry 4 "$base/$file" -o "$work/$file"
  (cd "$work"; awk -v f="$file" '$2 == f' checksums | sha512sum -c -)
  tar -xzf "$work/$file" -C "$root" caddy
  cp "$work/console.tar" "$root/kc-console"
  tar -czf "$work/package.tar.gz" -C "$work/$arch" console
  "$RUNNER_TEMP/oci-publish" --package "$work/package.tar.gz" --kind bootstrap \
    --name console --version "$version" --arch "$arch" --registry "$prefix" --profile binary
done
ref="$prefix/package-console:$KC_PACKAGE_STAGING_TAG"
digest=$(crane digest "$ref")
for arch in amd64 arm64; do
  crane config --platform "linux/$arch" "${ref%:*}@$digest" |
    jq -e --arg sha "$GITHUB_SHA" --arg arch "$arch" \
      '.architecture == $arch and .config.Labels["org.opencontainers.image.revision"] == $sha'
done
if [[ "$GITHUB_REF" == refs/heads/master || "$GITHUB_REF" == refs/tags/v* ]]; then
  crane tag "${ref%:*}@$digest" "$version"
  ref="${ref%:*}:$version"
  [[ "$(crane digest "$ref")" == "$digest" ]]
fi
echo "$ref@$digest" | tee -a "$GITHUB_STEP_SUMMARY"
