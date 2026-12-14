{
  description = "CollabMD development environment";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { nixpkgs, ... }:
    let
      lib = nixpkgs.lib;
      forAllSystems = lib.genAttrs [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];
    in
    {
      devShells = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          # Browsers downloaded by `npx playwright install` do not run on
          # NixOS, so on Linux the shell points Playwright at nixpkgs' builds.
          nixPlaywright = pkgs.stdenv.hostPlatform.isLinux;
        in
        {
          default = pkgs.mkShell {
            packages = [
              pkgs.nodejs_26
              pkgs.ripgrep
              pkgs.git
              pkgs.openssh
            ];

            env = lib.optionalAttrs nixPlaywright {
              PLAYWRIGHT_NIX_BROWSERS = "${pkgs.playwright-driver.browsers}";
              PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
              PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true";
            };

            # The npm @playwright/test version can differ from nixpkgs'
            # playwright-driver, so expose the Nix browsers under the revision
            # directory names that the installed playwright-core expects.
            shellHook = lib.optionalString nixPlaywright ''
              # Headless Chromium needs a default font configuration even on minimal Linux.
              if [ -z "$FONTCONFIG_FILE" ] && [ -z "$FONTCONFIG_PATH" ] && [ ! -r /etc/fonts/fonts.conf ]; then
                export FONTCONFIG_FILE="${pkgs.makeFontsConf { fontDirectories = [ ]; }}"
              fi

              if [ -f node_modules/playwright-core/browsers.json ]; then
                export PLAYWRIGHT_BROWSERS_PATH="$PWD/.tmp/playwright-browsers"
                mkdir -p "$PLAYWRIGHT_BROWSERS_PATH"
                node -e '
                  const { browsers } = require("./node_modules/playwright-core/browsers.json");
                  for (const b of browsers) console.log(b.name.replace(/-/g, "_"), b.revision);
                ' | while read -r name revision; do
                  for src in "$PLAYWRIGHT_NIX_BROWSERS/$name"-*; do
                    if [ -d "$src" ]; then
                      browser=$(basename "$src")
                      if [ "$browser" != "$name-$revision" ]; then
                        echo "collabmd: warning: Nix provides $browser but Playwright expects $name-$revision" >&2
                      fi
                      dest="$PLAYWRIGHT_BROWSERS_PATH/$name-$revision"
                      if [ -L "$dest" ] || [ ! -e "$dest" ]; then
                        ln -sfn "$src" "$dest"
                      fi
                    fi
                  done
                done
              else
                echo "collabmd: run 'npm ci' and re-enter the shell to set up Playwright browsers" >&2
              fi
            '';
          };
        }
      );
    };
}
