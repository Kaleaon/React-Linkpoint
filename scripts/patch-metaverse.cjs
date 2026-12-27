const fs = require('fs');
const path = require('path');

/**
 * Read the viewer identity from its single source of truth so the login handshake
 * and the rest of the app can never disagree (TPV_COMPLIANCE.md section 1).
 */
function readViewerIdentity(root = path.join(__dirname, '..')) {
  const text = fs.readFileSync(path.join(root, 'src/linkpoint/viewer-identity.ts'), 'utf8');
  const channel = (text.match(/export const VIEWER_CHANNEL\s*=\s*'([^']+)'/) || [])[1];
  const version = (text.match(/export const VIEWER_VERSION\s*=\s*'([^']+)'/) || [])[1];
  if (!channel || !version)
    throw new Error('Could not read VIEWER_CHANNEL / VIEWER_VERSION from viewer-identity.ts');
  return { channel, version };
}

/**
 * node-metaverse logs in as channel "libnmv" with its own package version. Make it
 * identify as this viewer instead. Pure so it can be tested; returns the new text,
 * or null when the file does not have the expected shape (so a library update
 * that changes it is noticed rather than silently left unpatched).
 */
function patchLoginIdentity(content, channel, version) {
  const channelLiteral = "channel: 'libnmv'";
  const versionLine = 'const version = packageJson.version;';
  if (
    content.includes(`channel: ${JSON.stringify(channel)}`) &&
    content.includes(`const version = ${JSON.stringify(version)};`)
  )
    return content; // already patched
  if (!content.includes(channelLiteral) || !content.includes(versionLine)) return null;
  return content
    .replace(channelLiteral, `channel: ${JSON.stringify(channel)}`)
    .replace(versionLine, `const version = ${JSON.stringify(version)};`);
}

/**
 * Forward client-supplied 32-character MD5 `id0` and `mac` hashes into the XML-RPC
 * login payload (TPV_COMPLIANCE.md §2) instead of sharing one server `deviceToken.json`
 * file or synthesizing a colon-separated MAC from the avatar name.
 */
function patchLoginHardwareIdentity(content) {
  if (content.includes('const resolvedId0 = clientId0 ||')) return content; // already patched
  const hardwareBlock = `        const nameHash = Utils_1.Utils.SHA1String(params.firstName + params.lastName + viewerDigest);
        const macAddress = [];
        for (let i = 0; i < 12; i = i + 2) {
            macAddress.push(nameHash.substring(i, i + 2));
        }
        let hardwareID = null;
        const hardwareIDFile = path.resolve(__dirname, 'deviceToken.json');
        try {
            const hwID = await fs.promises.readFile(hardwareIDFile);
            const data = JSON.parse(hwID.toString('utf-8'));
            hardwareID = data.id0;
        }
        catch (_e) {
        }
        if (hardwareID === null || !validator_1.default.isUUID(String(hardwareID), 'loose')) {
            hardwareID = UUID_1.UUID.random().toString();
            await fs.promises.writeFile(hardwareIDFile, JSON.stringify({ id0: hardwareID }));
        }`;
  const fieldsBlock = `                    id0: Utils_1.Utils.MD5String(String(hardwareID)),
                    mac: macAddress.join(':'),`;
  if (!content.includes(hardwareBlock) || !content.includes(fieldsBlock)) return null;

  const replacementHardwareBlock = `        const clientId0 = typeof params.id0 === 'string' && /^[0-9a-f]{32}$/i.test(params.id0) ? params.id0.toLowerCase() : null;
        const clientMac = typeof params.mac === 'string' && /^[0-9a-f]{32}$/i.test(params.mac) ? params.mac.toLowerCase() : null;
        let hardwareID = null;
        if (!clientId0 || !clientMac) {
            const hardwareIDFile = path.resolve(__dirname, 'deviceToken.json');
            try {
                const hwID = await fs.promises.readFile(hardwareIDFile);
                const data = JSON.parse(hwID.toString('utf-8'));
                hardwareID = data.id0;
            }
            catch (_e) {
            }
            if (hardwareID === null || !validator_1.default.isUUID(String(hardwareID), 'loose')) {
                hardwareID = UUID_1.UUID.random().toString();
                try {
                    await fs.promises.writeFile(hardwareIDFile, JSON.stringify({ id0: hardwareID }));
                }
                catch (_e) {
                }
            }
        }
        const resolvedId0 = clientId0 || Utils_1.Utils.MD5String(String(hardwareID));
        const resolvedMac = clientMac || Utils_1.Utils.MD5String(String(hardwareID) + ':mac');`;
  const replacementFieldsBlock = `                    id0: resolvedId0,
                    mac: resolvedMac,`;

  return content
    .replace(hardwareBlock, replacementHardwareBlock)
    .replace(fieldsBlock, replacementFieldsBlock);
}

/**
 * Seed capability endpoints can briefly return 404 while the simulator is bringing the agent's
 * capability host online. The upstream constructor makes one request, dumps the complete `got`
 * error, and leaves every subsequent capability lookup waiting forever. Replace that request with
 * a bounded retry which always releases waiters after its final attempt.
 */
function patchCapsSeedRetry(content) {
  const original = `        this.requestPost(seedURL, LLSD.LLSD.formatXML(req), 'application/llsd+xml').then((resp) => {
            this.capabilities = LLSD.LLSD.parseXML(resp.body);
            this.gotSeedCap = true;
            this.onGotSeedCap.next();
            if (this.capabilities.EventQueueGet) {
                if (this.eventQueueClient !== null) {
                    void this.eventQueueClient.shutdown();
                }
                this.eventQueueClient = new EventQueueClient_1.EventQueueClient(this.agent, this, this.clientEvents);
            }
        }).catch((err) => {
            console.error('Error getting seed capability');
            console.error(err);
        });`;
  const replacement = `        this.seedURL = seedURL;
        const requestSeed = async () => {
            const maxAttempts = 30;
            let lastError;
            for (let attempt = 0; attempt < maxAttempts && this.active; attempt++) {
                if (attempt > 0) {
                    await new Promise((resolve) => setTimeout(resolve, 2000));
                }
                if (!this.active) return;
                try {
                    const resp = await this.requestPost(seedURL, LLSD.LLSD.formatXML(req), 'application/llsd+xml');
                    this.capabilities = LLSD.LLSD.parseXML(resp.body);
                    this.gotSeedCap = true;
                    this.onGotSeedCap.next();
                    if (this.capabilities.EventQueueGet) {
                        if (this.eventQueueClient !== null) {
                            void this.eventQueueClient.shutdown();
                        }
                        this.eventQueueClient = new EventQueueClient_1.EventQueueClient(this.agent, this, this.clientEvents);
                    }
                    return;
                }
                catch (err) {
                    lastError = err;
                }
            }
            if (!this.active) return;
            this.gotSeedCap = true;
            this.onGotSeedCap.next();
            const status = lastError && lastError.response && lastError.response.statusCode;
            console.warn('[Caps] Seed capability unavailable after retries' + (status ? ' (HTTP ' + status + ')' : '') + ': ' + ((lastError && lastError.message) || lastError));
        };
        void requestSeed();`;
  if (content.includes('const requestSeed = async () => {')) {
    if (!content.includes('this.seedURL = seedURL;')) {
      return content.replace(
        'const requestSeed = async () => {',
        'this.seedURL = seedURL;\n        const requestSeed = async () => {',
      );
    }
    return content;
  }
  if (!content.includes(original)) return null;
  return content.replace(original, replacement);
}

/**
 * node-metaverse's Comms.js omits `im.MessageBlock.Offline` and `im.MessageBlock.Dialog`
 * when creating InstantMessageEvent instances. Preserve both so offline IM deliveries
 * can be distinguished from live IMs (suppressing Away auto-replies) and dialog codes
 * remain available to ViewerSession.
 */
function patchCommsInstantMessage(content) {
  if (content.includes('imEvent.offline = im.MessageBlock.Offline;')) {
    return content;
  }
  const target = 'imEvent.flags = InstantMessageEventFlags_1.InstantMessageEventFlags.';
  if (!content.includes(target)) return null;
  return content.replace(
    /(imEvent\.flags = InstantMessageEventFlags_1\.InstantMessageEventFlags\.[a-zA-Z0-9_]+;)/g,
    '$1\n                                    imEvent.offline = im.MessageBlock.Offline;\n                                    imEvent.dialog = im.MessageBlock.Dialog;',
  );
}

function applyPatches(options = {}) {
  // When running from an asar archive, packages were already patched at build time.
  if (__dirname.includes('.asar')) return;
  const { strict = require.main === module } = options;

  // 1. Packet.js: ignore harmless packet padding / newer unparsed fields
  const packetPath = path.join(
    __dirname,
    '../node_modules/@caspertech/node-metaverse/dist/lib/classes/Packet.js',
  );
  if (fs.existsSync(packetPath)) {
    let content = fs.readFileSync(packetPath, 'utf8');
    const target =
      "console.error('WARNING: Finished reading ' + (0, MessageClasses_1.nameFromID)(messageID) + ' but we\\'re not at the end of the packet (' + pos + ' < ' + buf.length + ', seq ' + this.sequenceNumber + ')');";
    if (content.includes(target)) {
      content = content.replace(
        target,
        '// Second Life simulator packets frequently contain extra padding or newer unparsed fields; ignore gracefully',
      );
      fs.writeFileSync(packetPath, content, 'utf8');
      console.log('[patch-metaverse] Patched Packet.js successfully.');
    }
  }

  // 2. FriendCommands.js: online status fixes
  const friendCommandsPath = path.join(
    __dirname,
    '../node_modules/@caspertech/node-metaverse/dist/lib/classes/commands/FriendCommands.js',
  );
  if (fs.existsSync(friendCommandsPath)) {
    let fcContent = fs.readFileSync(friendCommandsPath, 'utf8');
    let modified = false;

    const onlineTarget = 'if (this.friendsList.has(uuidStr) === undefined)';
    if (fcContent.includes(onlineTarget)) {
      fcContent = fcContent.replaceAll(onlineTarget, 'if (!this.friendsList.has(uuidStr))');
      modified = true;
    }

    const onlineCheckTarget = 'if (friend && !friend.online) {';
    const onlineCheckReplacement = 'if (friend) {';
    if (fcContent.includes(onlineCheckTarget)) {
      fcContent = fcContent.replace(onlineCheckTarget, onlineCheckReplacement);
      modified = true;
    }

    const offlineCheckTarget = 'if (friend !== undefined && friend.online) {';
    const offlineCheckReplacement = 'if (friend !== undefined) {';
    if (fcContent.includes(offlineCheckTarget)) {
      fcContent = fcContent.replace(offlineCheckTarget, offlineCheckReplacement);
      modified = true;
    }

    if (modified) {
      fs.writeFileSync(friendCommandsPath, fcContent, 'utf8');
      console.log('[patch-metaverse] Patched FriendCommands.js successfully for online status.');
    }
  }

  // 3. LoginHandler.js: viewer identity and persistent MD5 mac/id0 forwarding
  const loginPath = path.join(
    __dirname,
    '../node_modules/@caspertech/node-metaverse/dist/lib/LoginHandler.js',
  );
  if (fs.existsSync(loginPath)) {
    const { channel, version } = readViewerIdentity();
    const original = fs.readFileSync(loginPath, 'utf8');
    const identityPatched = patchLoginIdentity(original, channel, version);
    if (identityPatched === null) {
      const message =
        '[patch-metaverse] LoginHandler.js has an unexpected shape; the login would not identify as ' +
        channel +
        '.';
      if (strict) throw new Error(message);
      console.error(message);
    } else {
      const hardwarePatched = patchLoginHardwareIdentity(identityPatched);
      if (hardwarePatched === null) {
        const message =
          '[patch-metaverse] LoginHandler.js has an unexpected hardware identity shape; client mac/id0 hashes were not wired.';
        if (strict) throw new Error(message);
        console.error(message);
      } else if (hardwarePatched !== original) {
        fs.writeFileSync(loginPath, hardwarePatched, 'utf8');
        console.log(
          '[patch-metaverse] Login now identifies as ' +
            channel +
            ' ' +
            version +
            ' with persistent MD5 mac/id0.',
        );
      }
    }
  }

  // 4. Caps.js: texture capability headers (Accept: image/x-j2c) and error suppression
  const capsPath = path.join(
    __dirname,
    '../node_modules/@caspertech/node-metaverse/dist/lib/classes/Caps.js',
  );
  if (fs.existsSync(capsPath)) {
    let capsContent = fs.readFileSync(capsPath, 'utf8');
    let modified = false;

    const seedRetryPatched = patchCapsSeedRetry(capsContent);
    if (seedRetryPatched === null) {
      const message =
        '[patch-metaverse] Caps.js has an unexpected seed capability request shape; retries were not installed.';
      if (strict) throw new Error(message);
      console.error(message);
    } else if (seedRetryPatched !== capsContent) {
      capsContent = seedRetryPatched;
      modified = true;
    }

    // Enhance requestGet to support texture downloads with proper binary buffer and Accept header
    const requestGetTarget = `    async requestGet(requestURL) {
        const response = await got_1.default.get(requestURL, {
            https: {
                rejectUnauthorized: false,
            },
        });
        return { status: response.statusCode, body: response.body };
    }`;

    const requestGetReplacement = `    async requestGet(requestURL, options = {}) {
        const isTexture = typeof requestURL === 'string' && (requestURL.includes('texture_id=') || requestURL.includes('GetTexture'));
        const headers = {
            ...(isTexture ? {
                'Accept': 'image/x-j2c, image/jp2, application/octet-stream, */*',
                'User-Agent': 'Linkpoint/2.0.0 (Second Life Compatible Viewer)'
            } : {}),
            ...(options.headers || {})
        };
        const response = await got_1.default.get(requestURL, {
            headers,
            responseType: options.responseType || (isTexture ? 'buffer' : undefined),
            https: {
                rejectUnauthorized: false,
            },
            ...options
        });
        return { status: response.statusCode, body: response.body };
    }`;

    if (capsContent.includes(requestGetTarget)) {
      capsContent = capsContent.replace(requestGetTarget, requestGetReplacement);
      modified = true;
    }

    // Suppress raw console.log error dumps on cap calls (e.g. ChatSessionRequest)
    const capErrorDump = `        catch (error) {
            console.log('Error with cap ' + capName);
            console.log(error);
            throw error;
        }`;
    const capErrorSafe = `        catch (error) {
            if (capName !== 'ChatSessionRequest') {
                console.warn('[Caps] Cap ' + capName + ' error: ' + (error.message || error));
            }
            throw error;
        }`;

    if (capsContent.includes(capErrorDump)) {
      capsContent = capsContent.replaceAll(capErrorDump, capErrorSafe);
      modified = true;
    }

    // Request canonical AISv3 and UpdateAgentAppearance capabilities in seed cap
    const legacyUpdateCap = "        req.push('UpdateAvatarAppearance');";
    const modernUpdateCap = "        req.push('UpdateAgentAppearance');";
    if (capsContent.includes(legacyUpdateCap)) {
      capsContent = capsContent.replace(legacyUpdateCap, modernUpdateCap);
      modified = true;
    }
    const incrementCofCap = "        req.push('IncrementCOFVersion');";
    if (
      capsContent.includes(incrementCofCap) &&
      !capsContent.includes("req.push('InventoryAPIv3');")
    ) {
      capsContent = capsContent.replace(
        incrementCofCap,
        `${incrementCofCap}\n        req.push('InventoryAPIv3');`,
      );
      modified = true;
    }

    if (modified) {
      fs.writeFileSync(capsPath, capsContent, 'utf8');
      console.log(
        '[patch-metaverse] Patched Caps.js successfully for GetTexture and safe error logging.',
      );
    }
  }

  // 5. EventQueueClient.js: proper UUID formatting for ChatSessionRequest accept invitation
  const eqPath = path.join(
    __dirname,
    '../node_modules/@caspertech/node-metaverse/dist/lib/classes/EventQueueClient.js',
  );
  if (fs.existsSync(eqPath)) {
    let eqContent = fs.readFileSync(eqPath, 'utf8');
    let modified = false;

    const chatReqRegex =
      /const requested = \{\s*['"]method['"]:\s*['"]accept invitation['"],\s*['"]session-id['"]:\s*imSessionID\s*\};/;
    if (chatReqRegex.test(eqContent)) {
      eqContent = eqContent.replace(
        chatReqRegex,
        "const requested = {\n                                                    'method': 'accept invitation',\n                                                    'session-id': (imSessionID && typeof imSessionID === 'object' && imSessionID.constructor && imSessionID.constructor.name === 'UUID') ? new LLSD.UUID(imSessionID.toString()) : (typeof imSessionID === 'string' ? new LLSD.UUID(imSessionID) : imSessionID)\n                                                };",
      );
      modified = true;
    }

    const eqCatchRegex = /\}\)\.catch\(\(err\) => \{\s*console\.error\(err\);\s*\}\);/;
    if (eqCatchRegex.test(eqContent)) {
      eqContent = eqContent.replace(
        eqCatchRegex,
        '}).catch((err) => {\n                                                    console.warn("[ChatterBoxInvitation] ChatSessionRequest failed:", err.message || err);\n                                                });',
      );
      modified = true;
    }

    if (modified) {
      fs.writeFileSync(eqPath, eqContent, 'utf8');
      console.log(
        '[patch-metaverse] Patched EventQueueClient.js successfully for ChatSessionRequest.',
      );
    }
  }

  // 6. @caspertech/llsd/index.js: recognize node-metaverse UUID instances as LLSD UUID type
  const llsdPath = path.join(__dirname, '../node_modules/@caspertech/llsd/index.js');
  if (fs.existsSync(llsdPath)) {
    let llsdContent = fs.readFileSync(llsdPath, 'utf8');
    const uuidCheckTarget = `                if (value instanceof UUID)
                {
                    return 'uuid';
                }`;
    const uuidCheckReplacement = `                if (value instanceof UUID || (value && (typeof value.mUUID === 'string' || value.constructor?.name === 'UUID')))
                {
                    return 'uuid';
                }`;

    if (llsdContent.includes(uuidCheckTarget)) {
      llsdContent = llsdContent.replace(uuidCheckTarget, uuidCheckReplacement);
      fs.writeFileSync(llsdPath, llsdContent, 'utf8');
      console.log(
        '[patch-metaverse] Patched @caspertech/llsd index.js successfully for UUID interoperability.',
      );
    }
  }

  // 7. ObjectStoreLite.js: gracefully handle missing objects without error log pollution
  const oslPath = path.join(
    __dirname,
    '../node_modules/@caspertech/node-metaverse/dist/lib/classes/ObjectStoreLite.js',
  );
  if (fs.existsSync(oslPath)) {
    let oslContent = fs.readFileSync(oslPath, 'utf8');
    const missingObjError =
      "console.error('Error retrieving missing object after 5 attempts: ' + localID);";
    if (oslContent.includes(missingObjError)) {
      oslContent = oslContent.replace(
        missingObjError,
        '// Missing object after 5 attempts blacklisted gracefully',
      );
      fs.writeFileSync(oslPath, oslContent, 'utf8');
      console.log(
        '[patch-metaverse] Patched ObjectStoreLite.js successfully for missing object handling.',
      );
    }
  }

  // 8. Clean up any legacy AgentTyping patch that previously collided with
  // SetSimStatusInDatabase (Low 22 = 0xFFFF0016 = 4294901782). Standard Second Life
  // local typing uses ChatFromViewer (Type 4 = StartTyping, Type 5 = StopTyping)
  // and AgentAnimation (ANIM_AGENT_TYPE).
  const messageEnumPath = path.join(
    __dirname,
    '../node_modules/@caspertech/node-metaverse/dist/lib/enums/Message.js',
  );
  if (fs.existsSync(messageEnumPath)) {
    let enumCode = fs.readFileSync(messageEnumPath, 'utf8');
    const legacyLine = '\n    Message[Message["AgentTyping"] = 4294901782] = "AgentTyping";';
    if (enumCode.includes(legacyLine)) {
      enumCode = enumCode.replace(legacyLine, '');
      fs.writeFileSync(messageEnumPath, enumCode, 'utf8');
    }
  }

  const messageEnumDtsPath = path.join(
    __dirname,
    '../node_modules/@caspertech/node-metaverse/dist/lib/enums/Message.d.ts',
  );
  if (fs.existsSync(messageEnumDtsPath)) {
    let enumDtsCode = fs.readFileSync(messageEnumDtsPath, 'utf8');
    const legacyDtsLine = '\n    AgentTyping = 4294901782,';
    if (enumDtsCode.includes(legacyDtsLine)) {
      enumDtsCode = enumDtsCode.replace(legacyDtsLine, '');
      fs.writeFileSync(messageEnumDtsPath, enumDtsCode, 'utf8');
    }
  }

  const messageClassesPath = path.join(
    __dirname,
    '../node_modules/@caspertech/node-metaverse/dist/lib/classes/MessageClasses.js',
  );
  if (fs.existsSync(messageClassesPath)) {
    let mcCode = fs.readFileSync(messageClassesPath, 'utf8');
    let mcModified = false;
    if (mcCode.includes('\n__exportStar(require("./messages/AgentTyping"), exports);')) {
      mcCode = mcCode.replace('\n__exportStar(require("./messages/AgentTyping"), exports);', '');
      mcModified = true;
    }
    if (mcCode.includes('messages[4294901782] = "AgentTypingMessage";\n')) {
      mcCode = mcCode.replace('messages[4294901782] = "AgentTypingMessage";\n', '');
      mcModified = true;
    }
    if (mcModified) {
      fs.writeFileSync(messageClassesPath, mcCode, 'utf8');
    }
  }

  const messageClassesDtsPath = path.join(
    __dirname,
    '../node_modules/@caspertech/node-metaverse/dist/lib/classes/MessageClasses.d.ts',
  );
  if (fs.existsSync(messageClassesDtsPath)) {
    let mcDtsCode = fs.readFileSync(messageClassesDtsPath, 'utf8');
    if (mcDtsCode.includes('\nexport * from "./messages/AgentTyping";\n')) {
      mcDtsCode = mcDtsCode.replace('\nexport * from "./messages/AgentTyping";\n', '');
      fs.writeFileSync(messageClassesDtsPath, mcDtsCode, 'utf8');
    }
  }

  // 8. TextureEntry.js: use BigInt face bitfields so BoM avatar texture slots 32..43+ do not overflow 32-bit shifts
  const tePath = path.join(
    __dirname,
    '../node_modules/@caspertech/node-metaverse/dist/lib/classes/TextureEntry.js',
  );
  if (fs.existsSync(tePath)) {
    let teContent = fs.readFileSync(tePath, 'utf8');
    let teModified = false;
    if (teContent.includes('result.faceBits = (result.faceBits << 7) | (b & 0x7F);')) {
      teContent = teContent
        .replace('faceBits: 0,', 'faceBits: 0n,')
        .replace(
          'result.faceBits = (result.faceBits << 7) | (b & 0x7F);',
          'result.faceBits = (result.faceBits << 7n) | BigInt(b & 0x7F);',
        )
        .replace(
          'result.result = (result.faceBits !== 0);',
          'result.result = (result.faceBits !== 0n);',
        )
        .replaceAll(
          'for (let face = 0, bit = 1; face < result.bitfieldSize; face++, bit <<= 1) {\n                            if ((result.faceBits & bit) !== 0) {',
          'for (let face = 0, bit = 1n; face < result.bitfieldSize; face++, bit <<= 1n) {\n                            if ((result.faceBits & bit) !== 0n) {',
        )
        .replaceAll(
          'for (let face = 0, bit = 1; face < result.bitfieldSize; face++, bit <<= 1) {\n                                if ((result.faceBits & bit) !== 0) {',
          'for (let face = 0, bit = 1n; face < result.bitfieldSize; face++, bit <<= 1n) {\n                                if ((result.faceBits & bit) !== 0n) {',
        )
        .replace(
          `    static getFaceBitfieldBuffer(bitfield) {
        let byteLength = 0;
        let tmpBitfield = bitfield;
        while (tmpBitfield !== 0) {
            tmpBitfield >>= 7;
            byteLength++;
        }
        if (byteLength === 0) {
            const buf = Buffer.allocUnsafe(1);
            buf[0] = 0;
            return buf;
        }
        const bytes = Buffer.allocUnsafe(byteLength);
        for (let i = 0; i < byteLength; i++) {
            bytes[i] = ((bitfield >> (7 * (byteLength - i - 1))) & 0x7F);
            if (i < byteLength - 1) {
                bytes[i] |= 0x80;
            }
        }
        return bytes;
    }`,
          `    static getFaceBitfieldBuffer(bitfield) {
        let big = typeof bitfield === 'bigint' ? bitfield : BigInt(bitfield >>> 0);
        let byteLength = 0;
        let tmpBitfield = big;
        while (tmpBitfield !== 0n) {
            tmpBitfield >>= 7n;
            byteLength++;
        }
        if (byteLength === 0) {
            const buf = Buffer.allocUnsafe(1);
            buf[0] = 0;
            return buf;
        }
        const bytes = Buffer.allocUnsafe(byteLength);
        for (let i = 0; i < byteLength; i++) {
            bytes[i] = Number((big >> BigInt(7 * (byteLength - i - 1))) & 0x7Fn);
            if (i < byteLength - 1) {
                bytes[i] |= 0x80;
            }
        }
        return bytes;
    }`,
        )
        .replaceAll(
          '= 0;\n                }\n                textures[i] |= (1 << i);',
          '= 0n;\n                }\n                textures[i] |= (1n << BigInt(i));',
        )
        .replaceAll(
          '= 0;\n                }\n                rgbas[i] |= (1 << i);',
          '= 0n;\n                }\n                rgbas[i] |= (1n << BigInt(i));',
        )
        .replaceAll(
          '= 0;\n                }\n                repeatus[i] |= (1 << i);',
          '= 0n;\n                }\n                repeatus[i] |= (1n << BigInt(i));',
        )
        .replaceAll(
          '= 0;\n                }\n                repeatvs[i] |= (1 << i);',
          '= 0n;\n                }\n                repeatvs[i] |= (1n << BigInt(i));',
        )
        .replaceAll(
          '= 0;\n                }\n                offsetus[i] |= (1 << i);',
          '= 0n;\n                }\n                offsetus[i] |= (1n << BigInt(i));',
        )
        .replaceAll(
          '= 0;\n                }\n                offsetvs[i] |= (1 << i);',
          '= 0n;\n                }\n                offsetvs[i] |= (1n << BigInt(i));',
        )
        .replaceAll(
          '= 0;\n                }\n                rotations[i] |= (1 << i);',
          '= 0n;\n                }\n                rotations[i] |= (1n << BigInt(i));',
        )
        .replaceAll(
          '= 0;\n                }\n                materials[i] |= (1 << i);',
          '= 0n;\n                }\n                materials[i] |= (1n << BigInt(i));',
        )
        .replaceAll(
          '= 0;\n                }\n                medias[i] |= (1 << i);',
          '= 0n;\n                }\n                medias[i] |= (1n << BigInt(i));',
        )
        .replaceAll(
          '= 0;\n                }\n                glows[i] |= (1 << i);',
          '= 0n;\n                }\n                glows[i] |= (1n << BigInt(i));',
        )
        .replaceAll(
          '= 0;\n                }\n                materialIDs[i] |= (1 << i);',
          '= 0n;\n                }\n                materialIDs[i] |= (1n << BigInt(i));',
        )
        .replace(
          "        if (face > 32) {\n            console.error('Warning: Face number exceeds maximum number of faces: 32');\n        }",
          "        if (face > 44) {\n            console.error('Warning: Face number exceeds maximum number of faces: 44');\n        }",
        );
      teModified = true;
    }
    if (teModified) {
      fs.writeFileSync(tePath, teContent, 'utf8');
      console.log(
        '[patch-metaverse] Patched TextureEntry.js successfully for 64-bit BoM face bitfields.',
      );
    }
  }

  // 10. Comms.js: preserve ImprovedInstantMessage Offline and Dialog fields on InstantMessageEvent
  const commsPath = path.join(
    __dirname,
    '../node_modules/@caspertech/node-metaverse/dist/lib/classes/Comms.js',
  );
  if (fs.existsSync(commsPath)) {
    const commsContent = fs.readFileSync(commsPath, 'utf8');
    const patchedComms = patchCommsInstantMessage(commsContent);
    if (patchedComms === null) {
      const msg = '[patch-metaverse] Could not patch Comms.js for offline/dialog IM fields.';
      if (strict) throw new Error(msg);
      console.warn(msg);
    } else if (patchedComms !== commsContent) {
      fs.writeFileSync(commsPath, patchedComms, 'utf8');
      console.log('[patch-metaverse] Patched Comms.js successfully for offline/dialog IM fields.');
    }
  }
}

module.exports = {
  readViewerIdentity,
  patchLoginIdentity,
  patchLoginHardwareIdentity,
  patchCapsSeedRetry,
  patchCommsInstantMessage,
  applyPatches,
};

if (require.main === module) applyPatches();
