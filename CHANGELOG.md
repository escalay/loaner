# Changelog

## [0.10.0](https://github.com/escalay/loaner/compare/v0.9.2...v0.10.0) (2027-01-02)


### Features

* artifacts, and a password on any url ([#115](https://github.com/escalay/loaner/issues/115)) ([8335890](https://github.com/escalay/loaner/commit/83358900c2ad5d815e464e710fcf5ce2019adc7c))

## [0.9.2](https://github.com/escalay/loaner/compare/v0.9.1...v0.9.2) (2026-12-31)


### Fixes

* **deps:** require ws 8.23.4 for affected 8.x installs ([#109](https://github.com/escalay/loaner/issues/109)) ([5081195](https://github.com/escalay/loaner/commit/5081195c7416fdc8d7544cb58520cfcd0614d231))
* **deps:** update selector dependencies in prerendering and astro ([#112](https://github.com/escalay/loaner/issues/112)) ([a62e035](https://github.com/escalay/loaner/commit/a62e0357f4d26e21c3136db40f233d0cec779b63))
* **test:** isolate pre-push checks from the active Git worktree ([ef9d6bd](https://github.com/escalay/loaner/commit/ef9d6bdf3322506a3068097b778b0f2bf123a5c9))

## [0.9.1](https://github.com/escalay/loaner/compare/v0.9.0...v0.9.1) (2026-12-06)


### Fixes

* **machines:** every machine route takes a running machine's name ([db89091](https://github.com/escalay/loaner/commit/db89091208e793233f7cb65653881f52565467c7))
* **machines:** every machine route takes a running machine's name ([#105](https://github.com/escalay/loaner/issues/105)) ([db89091](https://github.com/escalay/loaner/commit/db89091208e793233f7cb65653881f52565467c7))


### Documentation

* **guide:** mount FUSE without allow_other in build-here-run-there ([db89091](https://github.com/escalay/loaner/commit/db89091208e793233f7cb65653881f52565467c7))

## [0.9.0](https://github.com/escalay/loaner/compare/v0.8.2...v0.9.0) (2026-12-06)


### Features

* **commands:** env on run_command and run_script ([f3419d4](https://github.com/escalay/loaner/commit/f3419d4836c229a6663fdd397e66b6b18af901c1))
* copy_files, runtime arch and command env; machines stay up in use ([#103](https://github.com/escalay/loaner/issues/103)) ([f3419d4](https://github.com/escalay/loaner/commit/f3419d4836c229a6663fdd397e66b6b18af901c1))
* **files:** copy files from one machine to another ([f3419d4](https://github.com/escalay/loaner/commit/f3419d4836c229a6663fdd397e66b6b18af901c1))
* **machines:** runtimes say their architecture, kernel and FUSE ([f3419d4](https://github.com/escalay/loaner/commit/f3419d4836c229a6663fdd397e66b6b18af901c1))


### Fixes

* **access:** a deployment's machine no longer counts against its key ([f3419d4](https://github.com/escalay/loaner/commit/f3419d4836c229a6663fdd397e66b6b18af901c1))
* **machines:** count every use as activity, and running commands too ([f3419d4](https://github.com/escalay/loaner/commit/f3419d4836c229a6663fdd397e66b6b18af901c1))
* **unkernel:** take the release that lists FUSE folders on 2-CPU machines ([f3419d4](https://github.com/escalay/loaner/commit/f3419d4836c229a6663fdd397e66b6b18af901c1))


### Documentation

* **guide:** save set-up as a snapshot, and follow long commands in fewer calls ([f3419d4](https://github.com/escalay/loaner/commit/f3419d4836c229a6663fdd397e66b6b18af901c1))

## [0.8.2](https://github.com/escalay/loaner/compare/v0.8.1...v0.8.2) (2026-12-02)


### Fixes

* **unkernel:** let a wasm machine's worker free its restored snapshot ([#101](https://github.com/escalay/loaner/issues/101)) ([191c143](https://github.com/escalay/loaner/commit/191c1433ce7a372cfed537fdaa8c30ac5c6b6db3))

## [0.8.1](https://github.com/escalay/loaner/compare/v0.8.0...v0.8.1) (2026-12-01)


### Fixes

* **deployments:** hand the upload link over whole ([#97](https://github.com/escalay/loaner/issues/97)) ([42cc6de](https://github.com/escalay/loaner/commit/42cc6de3fbd71491142dd827fde604693e951baa))

## [0.8.0](https://github.com/escalay/loaner/compare/v0.7.0...v0.8.0) (2026-12-01)


### Features

* **deployments:** run an app on the Node it pins and the pnpm its lockfile needs ([#94](https://github.com/escalay/loaner/issues/94)) ([ce32628](https://github.com/escalay/loaner/commit/ce32628d2d23e689c5f1968b3032a97ce262d786))


### Documentation

* 0.8.0 notes ([#95](https://github.com/escalay/loaner/issues/95)) ([0f7a6ab](https://github.com/escalay/loaner/commit/0f7a6abd30c31e4e8931e48e35e239ac4fd56c29))
* **benchmarks:** where a fork's time goes on 0.7.0 ([#92](https://github.com/escalay/loaner/issues/92)) ([126f4b8](https://github.com/escalay/loaner/commit/126f4b81ab5e19f43f34b42ad35fea987fcc4615))

## [0.7.0](https://github.com/escalay/loaner/compare/v0.6.4...v0.7.0) (2026-12-01)


### Features

* **machines:** say where a fork's time went in its event ([#90](https://github.com/escalay/loaner/issues/90)) ([796e132](https://github.com/escalay/loaner/commit/796e132fdd59b802e1b4067d180a7a31bc689ca7))


### Fixes

* **wasm:** keep no copy of a template's snapshot for each machine made from it ([#88](https://github.com/escalay/loaner/issues/88)) ([ec3db1c](https://github.com/escalay/loaner/commit/ec3db1cd701a28d5c78b29081328d26542532f10))


### Documentation

* 0.7.0 notes, and kit cli --sdk for the CLI's engine ([#91](https://github.com/escalay/loaner/issues/91)) ([d026dfa](https://github.com/escalay/loaner/commit/d026dfac38712f95c25331a99206fc42c21fab76))

## [0.6.4](https://github.com/escalay/loaner/compare/v0.6.3...v0.6.4) (2026-12-01)


### Fixes

* **engine:** pull base images from Google's mirror when Docker Hub refuses ([#84](https://github.com/escalay/loaner/issues/84)) ([ac0d248](https://github.com/escalay/loaner/commit/ac0d2487f1a23b8b985426268b9c0aa7ce5d4c73))


### Performance

* **machines:** resize a warm container machine for a create that asks another size ([#85](https://github.com/escalay/loaner/issues/85)) ([dcfa8c1](https://github.com/escalay/loaner/commit/dcfa8c10cb9158d13d891923058320f078c2b10e))


### Documentation

* **deployments:** say what a missing page answers, and what delete leaves ([#87](https://github.com/escalay/loaner/issues/87)) ([e1261fb](https://github.com/escalay/loaner/commit/e1261fbf4d765b169bfd5a10ec7f4b2189f0e893))

## [0.6.3](https://github.com/escalay/loaner/compare/v0.6.2...v0.6.3) (2026-12-01)


### Fixes

* **deployments:** hand an upload link over in a form gateways leave alone ([#82](https://github.com/escalay/loaner/issues/82)) ([8eb58d8](https://github.com/escalay/loaner/commit/8eb58d81fa3a658420faeb6302124103c1d18ea0))

## [0.6.2](https://github.com/escalay/loaner/compare/v0.6.1...v0.6.2) (2026-12-01)


### Fixes

* **deployments:** put an upload link on the server's public address ([#80](https://github.com/escalay/loaner/issues/80)) ([f5bf41a](https://github.com/escalay/loaner/commit/f5bf41ad3f7111716e942e5cd75e1765c0b1f50c))

## [0.6.1](https://github.com/escalay/loaner/compare/v0.6.0...v0.6.1) (2026-12-01)


### Fixes

* **deployments:** answer an upload's create with 201, so MCP shows its link ([#78](https://github.com/escalay/loaner/issues/78)) ([21ede53](https://github.com/escalay/loaner/commit/21ede53c4d0e01edaaf3578f421aa6b2c11f6c0a))

## [0.6.0](https://github.com/escalay/loaner/compare/v0.5.0...v0.6.0) (2026-12-01)


### Features

* **deployments:** an upload link that needs no key, for an agent's or a user's folder ([#76](https://github.com/escalay/loaner/issues/76)) ([3434e88](https://github.com/escalay/loaner/commit/3434e884150e6d6c99d99e9924b6e4bf3a52351b))
* **deployments:** give builds 2 GB, say when one runs out, and show a site's 404 page ([#75](https://github.com/escalay/loaner/issues/75)) ([998089b](https://github.com/escalay/loaner/commit/998089be98b1f8b9d49d467c2a48e5be3d392e0c))


### Documentation

* **deployments:** record that deployments shipped in 0.5.0 ([#70](https://github.com/escalay/loaner/issues/70)) ([849bb5a](https://github.com/escalay/loaner/commit/849bb5afa6e3d0fc7f7230f4eb75d16531863a3c))
* **releases:** lead 0.6.0's notes with upload links and build memory ([#77](https://github.com/escalay/loaner/issues/77)) ([59c86fd](https://github.com/escalay/loaner/commit/59c86fdaf4ccef04a4286db3631d5ce91a36247d))

## [0.5.0](https://github.com/escalay/loaner/compare/v0.4.0...v0.5.0) (2026-12-01)


### Features

* **cli:** the loaner command, with deploy, logs and open ([#63](https://github.com/escalay/loaner/issues/63)) ([62eeff2](https://github.com/escalay/loaner/commit/62eeff27f1c6e2b189287c45904090d1371053d3))
* **deploy:** keep 10 machines warm and allow 16 at once by default ([#51](https://github.com/escalay/loaner/issues/51)) ([378a6f6](https://github.com/escalay/loaner/commit/378a6f65b7a67a04f670899dff22f77d9606022e))
* **deployments:** deploy an app in one call ([#55](https://github.com/escalay/loaner/issues/55)) ([0e6dca9](https://github.com/escalay/loaner/commit/0e6dca970a7dc944b8b99d3c6cd4d6744d7f9d1a))
* **deployments:** keep a deployed app running ([#58](https://github.com/escalay/loaner/issues/58)) ([291ee1a](https://github.com/escalay/loaner/commit/291ee1a15d3c2ba77bfcb2dedf12e99129f99a1c))
* **deployments:** serve each deployment at a URL of its name ([#60](https://github.com/escalay/loaner/issues/60)) ([e30c3d9](https://github.com/escalay/loaner/commit/e30c3d934b7d967e2a62e6cd0e3bc162033d0f5a))
* **examples:** deploy a Hono, a Next.js and an Astro app ([#64](https://github.com/escalay/loaner/issues/64)) ([721eb08](https://github.com/escalay/loaner/commit/721eb08f48f7c31df84af4eeb4da5177f3b30b6c))
* **machines:** keep machines warm from templates ([#54](https://github.com/escalay/loaner/issues/54)) ([b79f019](https://github.com/escalay/loaner/commit/b79f0192359b25d648edcc65b85826deeaf9249f))
* **sdk:** deploy a folder, and manage deployments ([#62](https://github.com/escalay/loaner/issues/62)) ([eeddcf4](https://github.com/escalay/loaner/commit/eeddcf4af6e5ef2aaa4089b8d05f5f408d5bb868))
* **templates:** build Loaner's own node template at start ([#53](https://github.com/escalay/loaner/issues/53)) ([9202507](https://github.com/escalay/loaner/commit/92025079f5f8e1815be00d41e19ddb0865618393))
* **templates:** build templates for wasm machines too ([#43](https://github.com/escalay/loaner/issues/43)) ([56f43ad](https://github.com/escalay/loaner/commit/56f43ad9651a8d6ffeae8a217c330ece171308b3))


### Fixes

* **deployments:** keep the serving app supervised through an upload ([#61](https://github.com/escalay/loaner/issues/61)) ([66f334d](https://github.com/escalay/loaner/commit/66f334d547bf94dde3cff5d9290770b07a1e5d65))
* **deployments:** name where an app listens when it misses $PORT ([#65](https://github.com/escalay/loaner/issues/65)) ([54eb4ae](https://github.com/escalay/loaner/commit/54eb4ae0649b780bd199835907a802ee7f4dec5f))
* **deployments:** never keep a git token or serve dot files ([#56](https://github.com/escalay/loaner/issues/56)) ([7fe348d](https://github.com/escalay/loaner/commit/7fe348d00a600f0c961ae23208b648954ca2c3aa))
* **docker:** build again when containerd drops a layer's lease ([#45](https://github.com/escalay/loaner/issues/45)) ([74cf173](https://github.com/escalay/loaner/commit/74cf173dc77348e19a8de59135d1a4926295e535))
* **docker:** build again when containerd loses a layer ([#42](https://github.com/escalay/loaner/issues/42)) ([55fc8a2](https://github.com/escalay/loaner/commit/55fc8a26b6dd152436f3f503ea7a7ce0085a889f))
* **unkernel:** retry a distro fetch and cache images in CI ([#59](https://github.com/escalay/loaner/issues/59)) ([b677146](https://github.com/escalay/loaner/commit/b67714609e2ccc63c9390d373ddf8fa99fd0d31e))


### Documentation

* **benchmarks:** how far one box goes ([#50](https://github.com/escalay/loaner/issues/50)) ([f453555](https://github.com/escalay/loaner/commit/f4535557cd8736c5f6028164ff9e29ab80f347c9))
* count the mcp tools again ([#40](https://github.com/escalay/loaner/issues/40)) ([685a922](https://github.com/escalay/loaner/commit/685a922ef2c1db6cf5395c4f8bd12e59b6f61a92))
* **deployments:** record what is built and what comes next ([#57](https://github.com/escalay/loaner/issues/57)) ([3442657](https://github.com/escalay/loaner/commit/3442657c06803213bed1ff12a6da11aeaa2b9be6))
* **examples:** add a Playwright box and a Python data box, on both runtimes ([#44](https://github.com/escalay/loaner/issues/44)) ([aa57e10](https://github.com/escalay/loaner/commit/aa57e1085f57a40d6d0c6534a1f616a47b698ccf))
* **guide:** take an agent from a repository to a checked URL ([#66](https://github.com/escalay/loaner/issues/66)) ([7937260](https://github.com/escalay/loaner/commit/79372600aee64b6a8498699b34fbb449dd1a6be1))
* plan one-step deployments ([#52](https://github.com/escalay/loaner/issues/52)) ([3cd35f9](https://github.com/escalay/loaner/commit/3cd35f9007aec3e3f4ec1fe334b0e961965238c6))
* record the README demo as the browser fix ([#47](https://github.com/escalay/loaner/issues/47)) ([039be1a](https://github.com/escalay/loaner/commit/039be1a78e923a616bc863c9bd934f5f0a628a12))
* **releases:** lead 0.5.0's notes with deployments and the CLI ([#68](https://github.com/escalay/loaner/issues/68)) ([c90b392](https://github.com/escalay/loaner/commit/c90b3923768a1f0de012599fcae84cb8e0544097))

## [0.4.0](https://github.com/escalay/loaner/compare/v0.3.0...v0.4.0) (2026-11-30)


### Features

* **machines:** keep machines warm, so a plain create answers at once ([#36](https://github.com/escalay/loaner/issues/36)) ([347b10f](https://github.com/escalay/loaner/commit/347b10fc32c78a05725a6b90e4fc6029b58b648a))


### Fixes

* **deploy:** keep the installer running when it is piped into sh ([#28](https://github.com/escalay/loaner/issues/28)) ([b55f04f](https://github.com/escalay/loaner/commit/b55f04fdb2b8668ae6826974764d67a9ce36b514))
* **updates:** take the copy the updater puts back after a rollback ([#35](https://github.com/escalay/loaner/issues/35)) ([4d09da6](https://github.com/escalay/loaner/commit/4d09da6a3e4f90e7066d4c033320db2eb29cb1b1))


### Documentation

* **bench:** time wasm machines too, with RUNTIME ([#34](https://github.com/escalay/loaner/issues/34)) ([869cb1e](https://github.com/escalay/loaner/commit/869cb1e097743f0595ea1ba7bec7ef39b85d0be6))
* explain where a small server's time goes, and how to choose one ([#38](https://github.com/escalay/loaner/issues/38)) ([237962b](https://github.com/escalay/loaner/commit/237962be2304b1c22c02f33998233e22c2bd8052))
* lead the 0.4.0 notes with warm machines and the rollback fix ([#39](https://github.com/escalay/loaner/issues/39)) ([16a4cd5](https://github.com/escalay/loaner/commit/16a4cd51d1265f4d0cecef807e5f553b69321aaa))
* make the social card readable without context ([#31](https://github.com/escalay/loaner/issues/31)) ([e2791ab](https://github.com/escalay/loaner/commit/e2791aba9c1bb02fd1b349cfe87c219ff9fb33cf))
* publish benchmarks, with the script to time your own server ([#32](https://github.com/escalay/loaner/issues/32)) ([ade19c5](https://github.com/escalay/loaner/commit/ade19c50ce64b3027ca394e44bc056fb4bd83f10))

## [0.3.0](https://github.com/escalay/loaner/compare/v0.2.0...v0.3.0) (2026-11-30)


### Features

* **deploy:** install loaner with one command ([#25](https://github.com/escalay/loaner/issues/25)) ([9dcba93](https://github.com/escalay/loaner/commit/9dcba93e990971318ce4729d417e9a434160aa00))
* shared ports on every install ([#12](https://github.com/escalay/loaner/issues/12)) ([7865882](https://github.com/escalay/loaner/commit/7865882bdb5892447d9b818625ae26ab8a61c1a9))


### Documentation

* add a code of conduct, issue forms and a pull request template ([#14](https://github.com/escalay/loaner/issues/14)) ([ced8317](https://github.com/escalay/loaner/commit/ced8317c401108040d05461f6d9005b101304617))
* add runnable examples, tested against a real server ([#16](https://github.com/escalay/loaner/issues/16)) ([79e3ad4](https://github.com/escalay/loaner/commit/79e3ad4655d7e26c5acff5eb7865aba7c8d3d50e))
* add the roadmap ([#10](https://github.com/escalay/loaner/issues/10)) ([4864778](https://github.com/escalay/loaner/commit/486477835f1dd78a6f26d568ce7fcaf25731647f))
* explain how loaner fits together ([#13](https://github.com/escalay/loaner/issues/13)) ([5042bec](https://github.com/escalay/loaner/commit/5042bec4721307d353da3b8cdb948adee3399363))
* lead the 0.3.0 notes with shared ports and the compose version ([#27](https://github.com/escalay/loaner/issues/27)) ([334c562](https://github.com/escalay/loaner/commit/334c562d92942372c9c7a5e978aead807b2cc1ee))
* open the readme with a recording of a real run ([#18](https://github.com/escalay/loaner/issues/18)) ([98a195c](https://github.com/escalay/loaner/commit/98a195c120c4b28ad87c27b885e81c90b6edc25f))

## [0.2.0](https://github.com/escalay/loaner/compare/v0.1.0...v0.2.0) (2026-11-30)


### Features

* **access:** pin the OAuth origin and limit sign-ins per caller ([8b97604](https://github.com/escalay/loaner/commit/8b97604eca1e090013e9897dc2f0021b3e979436))
* add a headless machine and a shared adapter contract ([11de691](https://github.com/escalay/loaner/commit/11de6912dfb50c92c848a1791085df7eda91ec3e))
* add a streams part for following output by byte offset ([60f3c08](https://github.com/escalay/loaner/commit/60f3c086783a95303b5a619b60c67139afb2391d))
* add agent tools and the chat window ([3ddf760](https://github.com/escalay/loaner/commit/3ddf760731702e79c2815c9c1514f7371d0859cd))
* add machine stats and console logs to the machines API ([65888a4](https://github.com/escalay/loaner/commit/65888a4a6538be2b948808d1d6af2396500735f4))
* add the machine package with a desktop adapter ([b501ed7](https://github.com/escalay/loaner/commit/b501ed7984d81ba28ab243e1559c881b1bf04f6f))
* **api:** print new keys with the image's keys command ([2a3035a](https://github.com/escalay/loaner/commit/2a3035a004e3c32bcde686fc75edb621eb466e13))
* **deploy:** install with Docker Compose and update in place ([bde62a2](https://github.com/escalay/loaner/commit/bde62a2401a9dd990c2d72b0967efc1434b6eb5d))
* dock the agent chat on the unkernel desktop ([73618c0](https://github.com/escalay/loaner/commit/73618c0285b9e6913470bbf25a72a630f2018cd7))
* give the agent chat its own greeting and placeholder ([f8d23a7](https://github.com/escalay/loaner/commit/f8d23a7732a632b9f0544b5aa4573260e798a75b))
* install unkernel's headless app recipes through the machines API ([f8ed23a](https://github.com/escalay/loaner/commit/f8ed23a3ce95310733b8bfd1cbf6a0debe4aba79))
* **machines-api:** add an event feed and stop reasons ([e870f00](https://github.com/escalay/loaner/commit/e870f00ed5f2b779d6801bac29b38209aa44478e))
* **machines-api:** ask for keys on a deployed box, with an admin key and OAuth sign-in ([218d6ae](https://github.com/escalay/loaner/commit/218d6aefb71cad28a6943e05a0f87df5b4e26f89))
* **machines-api:** edit, search and batch-write files, and move folders as tar ([edb78e9](https://github.com/escalay/loaner/commit/edb78e916a4a47876ec881c3a9c7d6d01fbb9b62))
* **machines-api:** find machines by labels and name, and keep them alive ([6e68296](https://github.com/escalay/loaner/commit/6e6829645a128568fa7e609bcce202b67f3d49df))
* **machines-api:** fork a machine into running copies ([444a4b1](https://github.com/escalay/loaner/commit/444a4b18754f4f18e7af54ec5b069982bff96eaf))
* **machines-api:** give each API its own docker namespace, and refuse one another API owns ([9455bf9](https://github.com/escalay/loaner/commit/9455bf9afc29984284501f5d213da9b39a30df29))
* **machines-api:** give each machine network rules, enforced outside it ([1829c98](https://github.com/escalay/loaner/commit/1829c9865ca1fb5289aeaef2bf8a3e7ed95da5fa))
* **machines-api:** give made keys their own machines, within a policy ([610bf03](https://github.com/escalay/loaner/commit/610bf03d4aea269845a3f92ea9a31a12f2aa6e32))
* **machines-api:** hold container machines to a disk limit ([5dbb3c0](https://github.com/escalay/loaner/commit/5dbb3c000c25cd868c16b941c02a5e82ef488b45))
* **machines-api:** install every recipe on container machines, refusing the two they can't hold ([e29d0dd](https://github.com/escalay/loaner/commit/e29d0dddd030b60ed1734acc334457eaeabae2bf))
* **machines-api:** keep container machines across an API restart ([278fab4](https://github.com/escalay/loaner/commit/278fab4a141001e27348f0114ba28f0e1df0b35a))
* **machines-api:** list the fork copies that passed, and close the guide's last gaps ([1a6272e](https://github.com/escalay/loaner/commit/1a6272e68294421dc96f451f7091518d693d87fe))
* **machines-api:** point at the error lines of a failed command ([693d8d7](https://github.com/escalay/loaner/commit/693d8d7edd2e5b05742dcb1f205e67af2a957b5a))
* **machines-api:** post events to webhooks, signed and retried ([c42b6f1](https://github.com/escalay/loaner/commit/c42b6f1084ca2f9074a91ccc96853cc47ff506e6))
* **machines-api:** run a command on each fork copy and list copies by source ([f384e7f](https://github.com/escalay/loaner/commit/f384e7f4fcafa2a693e0275a701448988dacbe4d))
* **machines-api:** run a whole script as one command ([4164f8f](https://github.com/escalay/loaner/commit/4164f8fd39bbec54856c6b433284caa37c732456))
* **machines-api:** run machines as docker containers, chosen per machine ([bd1033b](https://github.com/escalay/loaner/commit/bd1033b3778817d666df49520659c48f918cc5f9))
* **machines-api:** say plainly when edit_file applied every edit ([af2e783](https://github.com/escalay/loaner/commit/af2e783cd8aec0d7cbf27612c36647c0a560d0fb))
* **machines-api:** share a machine's port at a public URL ([2686ab0](https://github.com/escalay/loaner/commit/2686ab08539e3550d28683d87b4cb1b389be36e4))
* **machines-api:** show each machine's runtime and capabilities ([a288d5c](https://github.com/escalay/loaner/commit/a288d5c68dd9c360b7b851954aefcc02a2463457))
* **machines-api:** show OpenAPI examples that work as they are ([7b69fb1](https://github.com/escalay/loaner/commit/7b69fb1e1eddeeff08029bf6c50f1f11f9986241))
* **machines-api:** spread container machines over several docker engines ([0a019a9](https://github.com/escalay/loaner/commit/0a019a9e74f33d79e680885af3ebc71747cc8d75))
* **machines-api:** start machines from templates built from any image or Dockerfile ([322fb81](https://github.com/escalay/loaner/commit/322fb8145f8554c41af6120c34508cf8a5b46fa4))
* **machines-api:** wait for a port to open, and list listening ports ([b346e8e](https://github.com/escalay/loaner/commit/b346e8e1a68ba0d41f5f92c270bd437f641d7f59))
* publish the machine tools over WebMCP ([93bd3e7](https://github.com/escalay/loaner/commit/93bd3e734e6edabf6619597fb6d36edaaa889f1b))
* read machine stats with unkernel's /proc reader ([05e8f89](https://github.com/escalay/loaner/commit/05e8f89e3f73064246bc36acb7bd6310107d7bdf))
* **sdk:** add a TypeScript client for the Machines API ([04e71ed](https://github.com/escalay/loaner/commit/04e71ed24eb7ed720de9e255e0f9feaec032221f))
* **sdk:** publish the client to npm as loaner ([236bd19](https://github.com/escalay/loaner/commit/236bd19a1c1ce039114ddbf5282a05d662e9278f))
* serve machines, commands, files, ports and snapshots over REST and MCP ([11c9f6a](https://github.com/escalay/loaner/commit/11c9f6abfb60dd0fe50e19678d0870cee1a15a5c))
* show what the machine is doing while the agent's command runs ([7b8a7dc](https://github.com/escalay/loaner/commit/7b8a7dca63162f129767e4e990c18c8dc9c1039a))
* **telemetry:** send an anonymous usage report once a day ([47d9109](https://github.com/escalay/loaner/commit/47d9109e11ffdf013de882b17ebe7d7f5467fba3))
* **updates:** check for and install newer releases ([c939c2f](https://github.com/escalay/loaner/commit/c939c2f760641de8cc4ab0ae1a0fb4e895f05d83))


### Fixes

* **api:** install the API's own dependencies in the image ([dd7be9a](https://github.com/escalay/loaner/commit/dd7be9aafbb1cfd0c4939a6958d19979e5a47bfa))
* **docker:** build one image at a time per engine ([e1c260b](https://github.com/escalay/loaner/commit/e1c260bca23809c8ff36cac37bf4943b2d0c3332))
* **docker:** take an image a concurrent build finished first ([d077fa7](https://github.com/escalay/loaner/commit/d077fa7a7dbeec3692d508893732a1a4e2eb9225))
* **files:** give folder parameters a folder example ([9f0a0ea](https://github.com/escalay/loaner/commit/9f0a0eabeab3b1a325d584314442140d44c06554))
* keep MCP tool calls under a minute and never tell agents to rerun a command ([dfdf464](https://github.com/escalay/loaner/commit/dfdf464dc4c2574078843e97b9ceedb46666ec6c))
* **machines-api:** build alpine machines on 3.24, as unkernel's are ([0edc920](https://github.com/escalay/loaner/commit/0edc9206a76ec822be4c64fef153c5fb90c0632f))
* **machines-api:** close a container tunnel so the server inside sees it end ([257d778](https://github.com/escalay/loaner/commit/257d7786d9f5408439ba709ef218d169127cbe2f))
* **machines-api:** give a container's own memory, CPUs and uptime in its stats ([1574a65](https://github.com/escalay/loaner/commit/1574a65c64f04b737d94773f376016bd2cc089b9))
* **machines-api:** keep the front proxy's scheme on a shared port's requests ([26f27cb](https://github.com/escalay/loaner/commit/26f27cbb5f5ba20a5fe598de1d4984b413a5dcf2))
* **machines-api:** name each docker engine by its own ID, not its place in the list ([f3e5fbe](https://github.com/escalay/loaner/commit/f3e5fbe4b1f859c41f1f10e3eb7defc7f2287d76))
* **machines-api:** relay container ports through one perl process ([86e93ac](https://github.com/escalay/loaner/commit/86e93acb9a50bf2c0ea97e26e871b496af2f0d4b))
* **machines-api:** remove older machine image tags after a rebuild ([48d83d4](https://github.com/escalay/loaner/commit/48d83d431139f478cffbf2acec6d7b92af5b9032))
* **machines-api:** say 1 is running, not 1 are running ([f423fda](https://github.com/escalay/loaner/commit/f423fdab21cfabf7d97b85afd587100cb964b5eb))
* **machines-api:** show a running command's live byte count ([78cc990](https://github.com/escalay/loaner/commit/78cc990bc7848cbbeb1c162b0361cbfb4a0b5d0e))
* **machines-api:** start a signal's kill grace once it is delivered ([6cef91d](https://github.com/escalay/loaner/commit/6cef91d18aab3ffdcd27a0e564057d4bdff29060))
* **machines-api:** start a stopped container machine again on adoption ([442c3c0](https://github.com/escalay/loaner/commit/442c3c06ffa5b85f97a59974a59074928e67b522))
* **machines-api:** take ~ in cwd, explain a start failure, give fork slots an id ([8dd4773](https://github.com/escalay/loaner/commit/8dd47736868673350a81b27d5a50d1ae584bb8d5))
* **machines-api:** warm the docker driver up, stop containers at once, build each distro alone ([eed1a7f](https://github.com/escalay/loaner/commit/eed1a7fcf8460bff51c778eab30e894ab63a9bce))
* **sdk:** publish as loaner-sdk ([#9](https://github.com/escalay/loaner/issues/9)) ([e926279](https://github.com/escalay/loaner/commit/e92627948ea1e478e920c1f4c55344255f3b1a59))
* **updates:** take a product with no release yet as an answer ([39f7cd0](https://github.com/escalay/loaner/commit/39f7cd0d431a848f0a94009b7fb94c06c1abe977))


### Documentation

* **api:** keep a deployment's tooling out of a comment ([d4b8bb8](https://github.com/escalay/loaner/commit/d4b8bb80437182b04f86f33083047a395a42fac1))
* deploy the one image (Coolify), keys, sign-in, shared ports, templates and the SDK ([261f5f3](https://github.com/escalay/loaner/commit/261f5f39d3136c8fab2b6bd663df671765ec249e))
* describe the machines API in the repo guide ([a8a091d](https://github.com/escalay/loaner/commit/a8a091d4ee0229acb192be784e3ff50809f85fed))
* explain the docker driver, the runtimes and the compose stack ([4cc605c](https://github.com/escalay/loaner/commit/4cc605cacadd30ead5a11821dfca53ca9e59e1ee))
* guide agents through fork, scripts, edits, network rules and events ([73435a6](https://github.com/escalay/loaner/commit/73435a6cb747ce657beb88ea6149534c086eafa1))
* **machines-api:** close the gaps a cold run found on the one image ([8bb0313](https://github.com/escalay/loaner/commit/8bb0313feefe842fb0c95691bffc5556c900adf6))
* **machines-api:** describe both runtimes and proxy egress to agents ([564e976](https://github.com/escalay/loaner/commit/564e9767972a3bef67db7f4483b2a90f9ae1fe34))
* **machines-api:** keep llms.txt to the quickstart, with endpoints and tools on their own pages ([da53ac4](https://github.com/escalay/loaner/commit/da53ac4c224a08601c928c266665865fe144fc12))
* **machines-api:** name the wait cap and write_file's body in the quickstart ([2d57a83](https://github.com/escalay/loaner/commit/2d57a83863515338ede3e7e41c0b3227c52693f7))
* **machines-api:** say deb.debian.org covers the mirrors and names count while running ([21a95bc](https://github.com/escalay/loaner/commit/21a95bcdfc106c6cdf982b91b31491528a13cb64))
* **machines-api:** say node downloads itself and apt stays on deb.debian.org ([d72a93f](https://github.com/escalay/loaner/commit/d72a93f9116733ee828e553dfe309b91787a4850))
* **machines-api:** say what a fork keeps, what delete does, and how rules match ([379f8f2](https://github.com/escalay/loaner/commit/379f8f2d6c83ccf578ecd3e42072ffbda2f9de06))
* map the layers to folders ([797f117](https://github.com/escalay/loaner/commit/797f1176cc5d481d7f8125133fb6d7ae85847af3))
* note when Claude Code takes MCP tasks ([1f29fed](https://github.com/escalay/loaner/commit/1f29fede782d6997f33707a8c274965a4b2a1c56))
* **research:** bring Loaner's column up to date ([29fa078](https://github.com/escalay/loaner/commit/29fa078e0e2223cedd27ab28cbc540f13b6f11f5))
* write the README, security, contributing and third-party pages ([087d843](https://github.com/escalay/loaner/commit/087d8433adcbcd12cbbf119482995e645546a206))
