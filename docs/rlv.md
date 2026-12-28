# RLV (RestrainedLove)

RLV is **not part of the official Linden viewer**; there is no Linden specification. This implementation follows
Firestorm's RLVa (`Kaleaon/phoenix-firestorm-jules`, files `indra/newview/rlv*.cpp|h`, `llviewermessage.cpp`,
`fsnearbychathub.cpp`, `llagent.cpp`, `skins/default/xui/en/rlva_strings.xml`), which is (c) Kitty Barnett under
LGPL 2.1. It reports RLV 3.4.3 / RLVa 2.4.2, the versions that source reports.

It is off by default. Settings → Privacy → RestrainedLove (RLV) turns it on; turning it off, logging out, or
reconnecting forgets every restriction.

## Where it lives

| File                                    | What                                                                                                                                                                                    |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/linkpoint/rlv-data.ts`             | Command dictionary (174 names with their `n/y`, force and reply forms, strict and deprecated flags), synonyms, anonyms and the strings from `rlva_strings.xml`                          |
| `src/linkpoint/rlv-handler.ts`          | Parser, per-object restriction table, reference counting, exceptions (strict, permissive), modifiers, `@clear`, reply and force commands, and the decisions the rest of the viewer asks |
| `src/linkpoint/rlv.ts`                  | `RlvController` API backed by `RlvHandler` (it used to answer `@version` with an invented string)                                                                                       |
| `src/linkpoint/rlv-transport-policy.ts` | Central `SLBridge.call()` transport policy interceptor (detached for zero overhead when RLV is off)                                                                                     |
| `src/hooks/useRlvState.ts`              | Reactive React hook publishing live RLVa restriction state and name masking to viewer screens                                                                                           |

## What is enforced

- Commands: `llOwnerSay("@a=n,b=y,...")` only (chat type "owner say", leading `@`, longer than 3 characters). The line is never shown.
- Lifecycle: Settings → Privacy → RestrainedLove (RLV) is supported in standard mode; turning it off, logging out, or simulator disconnect clears every active restriction.
- Chat out: `@sendchat`, `@emote`, `@redirchat`, `@rediremote`, `@chatnormal/@chatshout/@chatwhisper`, `@sendchannel(_except)`. Chat in: `@recvchat(from)`, `@recvemote(from)`.
- IMs: `@sendim(to)`, `@recvim(from)`, `@startim(to)`, with exceptions, distance ranges, and auto-reply IM suppression under `@sendim=n`.
- Gestures: `@sendgesture` blocks chat-triggered, hotkey, direct, and RPC gesture execution in `ChatManager`, `GestureRuntimeEngine`, and `SLBridge`.
- Names and location: `@shownames`, `@shownametags`, `@showloc`, `@showworldmap`, `@showminimap`, `@shownearby` mask or hide region, parcel, coordinate, map, and resident details across `DesktopChrome`, `Map`, `Radar`, `TeleportHistoryFloater`, `LandmarkFloater`, `World3D`, and `FloatersDesktop`.
- Movement & Teleports: `@fly`, `@jump`, `@alwaysrun`, `@temprun` on keyboard controls; `@unsit`, `@sit`, `@sittp`, `@tploc`, `@tplocal`, `@tplm`, `@tplure` using live `world.isSitting()` and `agentPositionGlobal`.
- Transport-layer enforcement (`SLBridge.call()` & managers): `@detach`, `@remattach`, `@remoutfit`, `@addoutfit`, `@addattach`, `@touch*`, `@interact`, `@fartouch`, `@edit*`, `@rez`, `@showinv`, `@share`, `@viewnote`, `@pay`, `@buy`, `@setgroup`, `@showworldmap`, `@showloc`, and `@sendgesture` are enforced centrally at the transport/manager boundary and reflected in `OutfitViewer`, `ObjectInspector`, `Inventory`, and `NotecardFloater`.
- Replies on their channel (shouted, like the viewer): `@version`, `@versionnew`, `@versionnum[:impl]`, `@getstatus`, `@getstatusall`, `@getcommand`, `@getgroup`, `@getsitid`, `@getcam_*` for values set by `@setcam_*`.
- Force: `@fly`, `@unsit`, `@sit`, `@sitground`, `@tpto` (region and global coordinates) through live environment hooks.
- `@notify`: registrations are kept and `RlvHandler.notify()` sends to them.

## Not supported (reported honestly, never faked)

- `#RLV` shared-folder inventory commands and worn-outfit queries: `@attach*`, `@remoutfit` (force), `@getoutfit`, `@getattach`, `@getinv*`, `@findfolder*`, `@getpath*`, folder locks, `#RLV`. Force and reply forms answer `FAILED_UNSUPPORTED`; reply commands still send an empty answer on positive channels so scripts do not hang.
- Camera and render effects: `@setcam_*` force forms, `@setoverlay`, `@setsphere`, `@setenv`, `@setdebug`, `@camzoom*` (modifier values are stored and `@getcam_*min/max` reads them back; post-processing shaders and camera overrides are not applied).
- `@getcam_fov`, `@getcam_avdist`, `@getheightoffset`, `@adjustheight`, `@setgroup` (force).
- The virtual joystick and touch controls are not gated by `@fly`, `@jump` or `@alwaysrun`.

## Known differences from RLVa

- Ground-sit state has no parent object in the scene, so `world.isSitting()` reflects object sits.
- Debug output (`RestrainedLoveDebug`) is an event, not chat text.
- No IM-query support (`@version`, `@list`, `@stopim` sent as IMs).

## Environment hooks

All 18 viewer `RlvEnvironment` hooks are wired in `src/linkpoint/app.ts`: `selfId`, `sendChat`, `sendInstantMessage`, `avatarDistanceSquared`, `agentPositionGlobal`, `activeGroupName`, `sitObjectId`, `isSitting`, `stand`, `sit`, `sitOnGround`, `setFlying`, `isFlying`, `teleportToGlobal`, `teleportToRegion`, `nearbyAvatars`, `locationNames`, and `isOwnAttachment`.
