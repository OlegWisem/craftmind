# Server adapters

The default `vanilla` adapter uses standard Minecraft Java authentication and block mechanics. With `auth: "offline"`, use a server where offline authentication is explicitly permitted. For online-mode servers, select `auth: "microsoft"` and follow Mineflayer's account authentication flow. Authentication caches are private per profile.

A shared-world profile must define owner-authorized regions. `travel` defines the outer travel and natural resource exploration envelope, `build` the allowed building region, and `mine` the authorized gathering region. Use `land.protected` to exclude other builds and sensitive areas, `land.forest` for timber, `land.quarry` for natural harvesting, and `land.estate` for optional estate work. All boxes use `[minX,minY,minZ,maxX,maxY,maxZ]` inclusive. A private-world profile can derive these from spawn.

## Optional Amata module

Set `server.adapter` to `amata` only when connecting to Amata or a server known to implement the same compatible mechanics. Supply your own server, account, version, land permissions, and personal preferences. The adapter does not contain a preset account or server address.

| Mechanic | Reusable implementation |
| --- | --- |
| Inventory login challenge | Recognize the create, confirm, or login window using its localized title. The 16-item palette occupies slots 18–33. Generate a four-item sequence on explicitly requested registration, save it in the private profile, and select symbols by name after verifying the current menu. Never log the sequence. |
| Land claim | Place a lapis ore claim marker on an authorized clear block. Validate a localized server acknowledgement before marking a claim confirmed. |
| Return and retreat | Configurable `/home` and `/spawn` commands. Verify that `/home` lands near the saved marker. Vanilla walks back to its known home instead. |
| Bed respawn | Some servers open a nine-slot menu from a bed; recognize the expected four icons and select the respawn entry. Confirm the system message. Vanilla walks to the bed, activates it directly, and can sleep when the world permits it. The homestead records bed placement and respawn acknowledgment separately so it can verify a resumed binding. |
| Grave recovery | The grave plugin uses a text-display entity with the player's name above a chest. Match the exact owner and recheck the label and chest before opening. Only the bot's own recent grave is recovered automatically. |
| Dialogs | `amata-dialog.ts` handles Minecraft custom-click dialog packets for compatible server menus. Other servers can use the same dialog abstraction with their own supported action IDs. |
| Chat | The routing layer recognizes vanilla and the localized Amata/web channels, handles clan prefixes and multi-part messages, and passes context to the configured AI. Russian patterns are locale-specific protocol data. |
| Night preservation | The optional night policy recognizes requests to preserve night and records them for the next nights. It can be extended with locale-specific phrases. |
| Random travel | Set `server.randomTravel: true` on a fresh shared-world profile without a fixed `zone`. On first join, after authentication and chunk loading, the adapter sends `/rtp` and confirms a large position change or dimension transition. The runner then saves a bounded landing zone around the new location in the profile state. Later restarts reuse that saved zone and never random-teleport an established home. |
| Native protocol | The adapter contains the 26.3 teleport, attribute and input packet corrections from the original client experiment. The pinned npm client is verified on 26.1. For 26.3, use a compatible client and pathfinder implementation if needed. |

Amata's initial server onboarding, resource-pack acceptance, and player selection are server-specific. `register: true` requests fresh GUI registration. `acceptResourcePack: true` accepts the server's pack. If the world is not yet a survival world, finish the server's required onboarding before starting a mission.

## Verified environments

The strict cabin, survival hour and three-client lab evidence applies to Java 26.1 with the vanilla adapter. The Amata-compatible onboarding and random-travel path still needs its own live fixture. [Verification report](development/result.md#independent-reliability-review--2026-12-28)

## Write your own adapter

The `ServerAdapter` interface in `src/servers/adapter.ts` includes optional authentication, preparation, claim verification, return command, retreat command, and bed-menu hooks. Set `adapterModule` in a profile to a local JS/TS module exporting a default adapter object. The `clientModule` and `pathfinderModule` options accept a local compatible Mineflayer client and pathfinder implementation. Keep adaptations in modules so common survival and planning code can be reused across servers. Extend the existing chat, grave, and land parsers for new protocol formats and add synthetic fixtures for those messages.
