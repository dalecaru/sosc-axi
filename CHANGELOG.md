# Changelog

## [0.1.7](https://github.com/dalecaru/sosc-axi/compare/sosc-axi-v0.1.6...sosc-axi-v0.1.7) (2026-12-15)


### Features

* **asientos,mayor:** support inclusive date ranges ([#117](https://github.com/dalecaru/sosc-axi/issues/117)) ([4655e73](https://github.com/dalecaru/sosc-axi/commit/4655e737af6024bc5b9933a7c21a9daaaeaa01a0))
* **clientes,provincias:** add server-side search ([#115](https://github.com/dalecaru/sosc-axi/issues/115)) ([eac69eb](https://github.com/dalecaru/sosc-axi/commit/eac69eb7f748c955eb83d9f3e0666bdf2bb29d4b))
* **commands:** add movimientos command for funds movements ([#73](https://github.com/dalecaru/sosc-axi/issues/73)) ([1ec9d22](https://github.com/dalecaru/sosc-axi/commit/1ec9d220bf8987aa6ae45a27fd93ab982ffebc28))
* **comprobantes:** exclude deleted ventas and compras server-side ([#118](https://github.com/dalecaru/sosc-axi/issues/118)) ([6515b36](https://github.com/dalecaru/sosc-axi/commit/6515b36b2a92373cceb706947a7ceea35b33461b))
* expose additional listing filters ([#116](https://github.com/dalecaru/sosc-axi/issues/116)) ([b792609](https://github.com/dalecaru/sosc-axi/commit/b792609d7639c6f352b05c39d0065834707dcd70))


### Bug Fixes

* **api:** recognize HTTP 200 authentication failures ([#114](https://github.com/dalecaru/sosc-axi/issues/114)) ([43b8d9e](https://github.com/dalecaru/sosc-axi/commit/43b8d9e4a4d65d0141548a12432c5af24e3691ee)), refs [#74](https://github.com/dalecaru/sosc-axi/issues/74)
* **cli:** align help and response parsing with the OpenAPI spec ([#113](https://github.com/dalecaru/sosc-axi/issues/113)) ([3a3daf3](https://github.com/dalecaru/sosc-axi/commit/3a3daf33925b0d935cefa7d8bc8326819d577665))
* **clientes:** list only proveedor-only rows for --tipo proveedor ([#111](https://github.com/dalecaru/sosc-axi/issues/111)) ([6d1c1c9](https://github.com/dalecaru/sosc-axi/commit/6d1c1c9a89afb205007ae30da1b2ac53cd931153))
* **cli:** refuse lossy view --body export of sub-cent amounts ([#95](https://github.com/dalecaru/sosc-axi/issues/95)) ([357f646](https://github.com/dalecaru/sosc-axi/commit/357f646699eed078f7e2155efa3be28750077b9e))
* **cobros:** align cobro and pago bodies with the CobroPut and PagoPut specs ([#107](https://github.com/dalecaru/sosc-axi/issues/107)) ([2e930c3](https://github.com/dalecaru/sosc-axi/commit/2e930c391a99a2a8c7dcaa602bc34137df61b193))
* **commands:** confirm ventas archive and email API responses ([#99](https://github.com/dalecaru/sosc-axi/issues/99)) ([30ed55d](https://github.com/dalecaru/sosc-axi/commit/30ed55da91376b3b902dbec87c7f417db941e8f6))
* **commands:** make eventanilla --hasta inclusive ([#103](https://github.com/dalecaru/sosc-axi/issues/103)) ([5b06bea](https://github.com/dalecaru/sosc-axi/commit/5b06beab4a6b31dcf17451af46aeb903764609e6))
* **commands:** report ventas cae state from spec CaeGet fields ([#96](https://github.com/dalecaru/sosc-axi/issues/96)) ([388f947](https://github.com/dalecaru/sosc-axi/commit/388f9477b72389a090f5261e60c01d0cdde8a7fb))
* **commands:** respect clientes and cuentas row limits ([#102](https://github.com/dalecaru/sosc-axi/issues/102)) ([90c5327](https://github.com/dalecaru/sosc-axi/commit/90c5327edad48ea83e54e57f003e2a40627a7996))
* **commands:** use user token for tipos, provincias, actividades catalogs ([#101](https://github.com/dalecaru/sosc-axi/issues/101)) ([0b913f9](https://github.com/dalecaru/sosc-axi/commit/0b913f9da49a07f70770686ae00de469a8a758e5))
* **compras:** export purchases with productos via view --body ([#112](https://github.com/dalecaru/sosc-axi/issues/112)) ([08e5fd1](https://github.com/dalecaru/sosc-axi/commit/08e5fd19b05e78305dfb10ff752bec009926c486))
* **comprobantes:** align venta and compra invoice validation with the spec ([#108](https://github.com/dalecaru/sosc-axi/issues/108)) ([4c65b89](https://github.com/dalecaru/sosc-axi/commit/4c65b895d5a296e6f16d6567216c600237d81fc2))
* **comprobantes:** treat negative ids from PUT/DELETE as rejections ([#100](https://github.com/dalecaru/sosc-axi/issues/100)) ([7399488](https://github.com/dalecaru/sosc-axi/commit/7399488ce216a23e960839afb287033457cd7793))
* **cuits:** handle disabled CUITs ([#104](https://github.com/dalecaru/sosc-axi/issues/104)) ([0d1a0e4](https://github.com/dalecaru/sosc-axi/commit/0d1a0e4a66f82157bd917bd64fa5ce46b7f1d9f1))
* **iva:** report percepciones and remaining F2002 sections ([#109](https://github.com/dalecaru/sosc-axi/issues/109)) ([02b5994](https://github.com/dalecaru/sosc-axi/commit/02b599459b5687572853ec2864c25cfbf64c5301))
* **libroiva:** exclude deleted comprobantes ([#110](https://github.com/dalecaru/sosc-axi/issues/110)) ([27ec8bf](https://github.com/dalecaru/sosc-axi/commit/27ec8bf05ea4a91d0572acef1d830f9d01152875))
* re-verify API workarounds against live API ([#77](https://github.com/dalecaru/sosc-axi/issues/77)) ([#98](https://github.com/dalecaru/sosc-axi/issues/98)) ([d17cf52](https://github.com/dalecaru/sosc-axi/commit/d17cf527ca201cd785b71813ba6ed6aeceb929a4))
* **view:** export body IDs as integers ([#106](https://github.com/dalecaru/sosc-axi/issues/106)) ([8f5ec00](https://github.com/dalecaru/sosc-axi/commit/8f5ec00295534f7a591d02e81fa8691c691a4b23)), refs [#87](https://github.com/dalecaru/sosc-axi/issues/87)

## [0.1.6](https://github.com/dalecaru/sosc-axi/compare/sosc-axi-v0.1.5...sosc-axi-v0.1.6) (2026-12-11)


### Features

* **asientos:** add create, update, delete and view --body; cuentas tipo and search ([#66](https://github.com/dalecaru/sosc-axi/issues/66)) ([c1159f6](https://github.com/dalecaru/sosc-axi/commit/c1159f626a0b0ce14bb15eb9385ee49def487887))
* **cobros:** add --desde/--hasta to cobros and pagos ([#70](https://github.com/dalecaru/sosc-axi/issues/70)) ([0aee68d](https://github.com/dalecaru/sosc-axi/commit/0aee68d5bd3162cb3e39b5f54f55596fbc8960d6))
* **cobros:** add cobros and pagos create, update, delete and view --body ([#67](https://github.com/dalecaru/sosc-axi/issues/67)) ([d807ac4](https://github.com/dalecaru/sosc-axi/commit/d807ac4d472bd87c6e40fb318dc06d1dfac5df1d))
* **compras:** add compras create, update, delete and view --body ([#68](https://github.com/dalecaru/sosc-axi/issues/68)) ([65391da](https://github.com/dalecaru/sosc-axi/commit/65391da965894217bec3368048018b435b6fcc5c))
* **ventas:** add update, delete and archive ([#64](https://github.com/dalecaru/sosc-axi/issues/64)) ([2f21df9](https://github.com/dalecaru/sosc-axi/commit/2f21df9110ebda301e18ce538aa464fdbb28eb03))

## [0.1.5](https://github.com/dalecaru/sosc-axi/compare/sosc-axi-v0.1.4...sosc-axi-v0.1.5) (2026-10-23)


### Bug Fixes

* **clientes:** honor --registros outside the API's 16-50 page size ([#48](https://github.com/dalecaru/sosc-axi/issues/48)) ([9426b77](https://github.com/dalecaru/sosc-axi/commit/9426b77dbae670ac1e97247e816f6c074c91b29c))
* **eventanilla:** 90-day window counts back from today, not --hasta ([#46](https://github.com/dalecaru/sosc-axi/issues/46)) ([867715c](https://github.com/dalecaru/sosc-axi/commit/867715cb1bb589a829998357374433b35209b844))
* **productos:** drop --pagina and --registros, the API ignores both ([#50](https://github.com/dalecaru/sosc-axi/issues/50)) ([6edc848](https://github.com/dalecaru/sosc-axi/commit/6edc8485f6957bee1a1ed95e5c36bde54cd48fa3)), closes [#49](https://github.com/dalecaru/sosc-axi/issues/49)

## [0.1.4](https://github.com/dalecaru/sosc-axi/compare/sosc-axi-v0.1.3...sosc-axi-v0.1.4) (2026-10-23)


### Bug Fixes

* include the --hasta date in ventas, compras and cuentacorriente ([#42](https://github.com/dalecaru/sosc-axi/issues/42)) ([7980584](https://github.com/dalecaru/sosc-axi/commit/7980584e2bfe26603b383932d303140fe7da24a2))

## [0.1.3](https://github.com/dalecaru/sosc-axi/compare/sosc-axi-v0.1.2...sosc-axi-v0.1.3) (2026-10-23)


### Features

* add actividades and tipos search commands ([#40](https://github.com/dalecaru/sosc-axi/issues/40)) ([5ebf5a0](https://github.com/dalecaru/sosc-axi/commit/5ebf5a0f443cf460409105120728de8cf8a20ab7))
* **comprobantes:** add consulta filters to ventas and compras, fix listing pagination ([#31](https://github.com/dalecaru/sosc-axi/issues/31)) ([c44f5d1](https://github.com/dalecaru/sosc-axi/commit/c44f5d19d5f0f5d8de74ed78a575926bb9116159))
* **contabilidad:** add asientos, mayor, sumasysaldos, cuentas and centroscosto ([#33](https://github.com/dalecaru/sosc-axi/issues/33)) ([1e578bf](https://github.com/dalecaru/sosc-axi/commit/1e578bf23b8b1aef91eabc63678e1a89928eabef))
* **cuits:** add sct and ccma AFIP summaries ([#41](https://github.com/dalecaru/sosc-axi/issues/41)) ([c9d8f77](https://github.com/dalecaru/sosc-axi/commit/c9d8f77537bcd51fe5fefcec05cde78dbbfab6ab)), closes [#37](https://github.com/dalecaru/sosc-axi/issues/37)
* list grupos de modificadores ([#35](https://github.com/dalecaru/sosc-axi/issues/35)) ([#39](https://github.com/dalecaru/sosc-axi/issues/39)) ([48755b7](https://github.com/dalecaru/sosc-axi/commit/48755b7422b7d659bd2fd557002bddad87fb9e58))
* list unidades, provincias and índices de ajuste ([#38](https://github.com/dalecaru/sosc-axi/issues/38)) ([8abb237](https://github.com/dalecaru/sosc-axi/commit/8abb237e6c9842440ceabfc9f9d4b2a2f8d831b5)), closes [#34](https://github.com/dalecaru/sosc-axi/issues/34)

## [0.1.2](https://github.com/dalecaru/sosc-axi/compare/sosc-axi-v0.1.1...sosc-axi-v0.1.2) (2026-10-22)


### Features

* add libroiva, iva and eventanilla commands ([#22](https://github.com/dalecaru/sosc-axi/issues/22)) ([8cd3ecc](https://github.com/dalecaru/sosc-axi/commit/8cd3eccb4a7f04c6b92ab557917e643dcb84fa90))
* **clientes:** label each row cliente, proveedor or ambos without --tipo ([#28](https://github.com/dalecaru/sosc-axi/issues/28)) ([da54e62](https://github.com/dalecaru/sosc-axi/commit/da54e62656600076379a650300429e078bbc3e81))
* cobros, pagos, recibos and cuenta corriente ([#21](https://github.com/dalecaru/sosc-axi/issues/21)) ([05102f6](https://github.com/dalecaru/sosc-axi/commit/05102f6f63f8956e9d5add8f4b55867765a2327a)), closes [#17](https://github.com/dalecaru/sosc-axi/issues/17)
* list clientes, proveedores, productos and puntos de venta ([#24](https://github.com/dalecaru/sosc-axi/issues/24)) ([d8f6c18](https://github.com/dalecaru/sosc-axi/commit/d8f6c181a3be4fd1ad5e8b7ef809e0cfe8b8baa3)), closes [#19](https://github.com/dalecaru/sosc-axi/issues/19)
* **ventas:** add create, cae, pdf and email subcommands ([#27](https://github.com/dalecaru/sosc-axi/issues/27)) ([74c0911](https://github.com/dalecaru/sosc-axi/commit/74c0911ddf9a44290c5863b47b1a215af9b8f699))


### Bug Fixes

* **commands:** match clientes, productos and puntosventa to real API responses ([#25](https://github.com/dalecaru/sosc-axi/issues/25)) ([5cbdcae](https://github.com/dalecaru/sosc-axi/commit/5cbdcaee9123a7f3f692e60267c33a99c108bc4d))

## [0.1.1](https://github.com/dalecaru/sosc-axi/compare/sosc-axi-v0.1.0-alpha.2...sosc-axi-v0.1.1) (2026-10-22)


### Miscellaneous Chores

* stable releases, patch bumps while on 0.x ([#15](https://github.com/dalecaru/sosc-axi/issues/15)) ([5db2fcc](https://github.com/dalecaru/sosc-axi/commit/5db2fcc4eb76482fd93229cad0834960e50bac7d))

## [0.1.0-alpha.2](https://github.com/dalecaru/sosc-axi/compare/sosc-axi-v0.1.0-alpha.1...sosc-axi-v0.1.0-alpha.2) (2026-10-22)


### Features

* interactive login, status command, CUITs by number only ([#6](https://github.com/dalecaru/sosc-axi/issues/6)) ([1e46e0c](https://github.com/dalecaru/sosc-axi/commit/1e46e0c26fad9b1b844ca122d046ac847a7bf4dd))
* ventas and compras listings and detail for the active CUIT ([#3](https://github.com/dalecaru/sosc-axi/issues/3)) ([c667d62](https://github.com/dalecaru/sosc-axi/commit/c667d62a00f2a0c1b37817642ef26ef5b00dea01))

## [0.1.0-alpha.1](https://github.com/dalecaru/sosc-axi/compare/sosc-axi-v0.1.0-alpha.0...sosc-axi-v0.1.0-alpha.1) (2026-10-22)


### Bug Fixes

* pass packageName so `update` installs sosc-axi ([f869ed3](https://github.com/dalecaru/sosc-axi/commit/f869ed356f8c4364df4472c8b47480858efae71b))
