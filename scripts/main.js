Hooks.once('init', async function() {
    console.log('Misc Fixes | Initializing the automation suite...');
});

Hooks.once('ready', async function() {
    console.log('Misc Fixes | Locked, loaded, and ready to roll.');
});

Hooks.on('createChatMessage', async (message) => {
    // ==========================================
    // MODULE 0: THE GM SOCKET ROUTER (SCENE AGNOSTIC)
    // ==========================================
    const worldFlags = message.flags?.world;
    if (worldFlags?.isTauntSocket) {
        if (!game.user.isGM) return; 
        
        const activeGMs = game.users.filter(u => u.isGM && u.active).sort((a, b) => a.id.localeCompare(b.id));
        if (game.user.id !== activeGMs[0]?.id) return;

        (async () => {
            try {
                if (message.deletable) await message.delete(); 
                
                const data = worldFlags.tauntData;
                
                const battleScene = game.scenes.get(data.sceneId);
                if (battleScene) {
                    for (const tokenDoc of battleScene.tokens.contents) {
                        const actor = tokenDoc.actor;
                        if (!actor) continue;
                        const oldTaunts = actor.items.filter(i => i.type === 'effect' && i.getFlag('world', 'guardianTaunter') === data.guardianId);
                        if (oldTaunts.length > 0) {
                            await actor.deleteEmbeddedDocuments("Item", oldTaunts.map(i => i.id));
                        }
                    }
                }

                const targetTokenDoc = await fromUuid(data.targetTokenUuid);
                const targetActor = targetTokenDoc?.actor;
                if (!targetActor) return;

                const tauntEffect = {
                    name: `Taunted by ${data.guardianName}`,
                    type: "effect",
                    img: "icons/skills/social/intimidation-impressing.webp", 
                    system: {
                        slug: `taunted-by-${data.guardianId}`,
                        duration: { value: 1, unit: "rounds", expiry: "turn-start" },
                        description: { value: "You are taunted. Hostile actions against anyone other than the Guardian suffer a -1 circumstance penalty, and trigger the Off-Guard condition." },
                        context: {
                            origin: {
                                actor: data.guardianUuid,
                                token: data.guardianTokenUuid
                            }
                        },
                        rules: [
                            {
                                key: "TokenMark",
                                slug: "guardian",
                                uuid: data.guardianTokenUuid
                            },
                            {
                                key: "FlatModifier",
                                selector: ["attack", "spell-attack", "spell-dc", "class-dc", "dc"],
                                value: -1,
                                type: "circumstance",
                                predicate: [{"not": "target:mark:guardian"}] 
                            }
                        ]
                    },
                    flags: {
                        world: { guardianTaunter: data.guardianId }
                    }
                };

                await targetActor.createEmbeddedDocuments("Item", [tauntEffect]);
                console.log(`Misc Fixes | Taunt successfully routed and applied to ${data.targetTokenName}.`);
                
            } catch (err) {
                console.error("Misc Fixes | Taunt Socket Routing Failed:", err);
            }
        })();
        return; 
    }

    // ==========================================
    // MODULE 1: SPIRITUAL WEAPON LISTENER
    // ==========================================
    const context = message.flags?.pf2e?.context;
    
    if (context?.type === 'spell-cast') {
        const spellName = message.item?.name?.toLowerCase() || message.flavor?.toLowerCase() || "";
        if (spellName.includes('spiritual weapon')) {
            const castLevel = message.flags?.pf2e?.origin?.castLevel || message.flags?.pf2e?.castLevel || message.item?.system?.location?.heightenedLevel || message.item?.rank || context?.level || message.item?.system?.level?.value || 2;
            const casterToken = canvas.tokens.get(message.speaker?.token);
            const casterActor = casterToken?.actor || game.actors.get(message.speaker?.actor);
            if (casterActor) {
                casterActor.setFlag('world', 'spiritualWeaponLevel', castLevel);
                console.log(`Misc Fixes | Spiritual Weapon locked at Level ${castLevel} for ${casterActor.name}`);
            }
        }
    }

    // THE SYNC FIX 
    if (message.author.id !== game.user.id) return;

    // ==========================================
    // MODULE 2: GUARDIAN TAUNT OFF-GUARD
    // ==========================================
    // THE FIX: Explicitly check context type to avoid catching saving throws and damage rolls.
    const msgContextType = context?.type;
    const isHostileAction = ['attack-roll', 'spell-attack-roll', 'spell-cast'].includes(msgContextType) || 
                            (!msgContextType && ['action', 'feat', 'spell'].includes(message.item?.type));

    if (isHostileAction) {
        const attackerToken = canvas.tokens.get(message.speaker?.token);
        const attackerActor = attackerToken?.actor || game.actors.get(message.speaker?.actor);
        
        if (attackerActor) {
            const tauntEffect = attackerActor.items.find(i => i.getFlag('world', 'guardianTaunter'));
            if (tauntEffect) {
                const guardianId = tauntEffect.getFlag('world', 'guardianTaunter');
                
                let targetedAllies = false;
                let targetedGuardian = false;

                const actionTargets = new Set(game.user.targets);
                if (context?.target?.token) {
                    const tokenId = context.target.token.split('.').pop();
                    const t = canvas.tokens.get(tokenId);
                    if (t) actionTargets.add(t);
                }

                if (actionTargets.size > 0) {
                    actionTargets.forEach(t => {
                        if (t.actor?.id === guardianId) {
                            targetedGuardian = true;
                        } else if (t.actor?.alliance === 'party') { 
                            targetedAllies = true;
                        }
                    });

                    if (targetedAllies && !targetedGuardian) {
                        const alreadyOffGuard = attackerActor.items.some(i => i.system?.slug === 'taunt-off-guard-penalty');
                        
                        if (!alreadyOffGuard) {
                            const offGuardEffect = {
                                name: "Off-Guard (Taunt Penalty)",
                                type: "effect",
                                img: "systems/pf2e/icons/conditions/off-guard.webp",
                                system: {
                                    slug: "taunt-off-guard-penalty",
                                    duration: { value: 1, unit: "rounds", expiry: "turn-start" },
                                    description: { value: "You ignored a Guardian's taunt. You are Off-Guard." },
                                    rules: [
                                        { key: "FlatModifier", selector: "ac", value: -2, type: "circumstance" },
                                        { key: "RollOption", domain: "all", option: "off-guard" }
                                    ]
                                }
                            };
                            
                            attackerActor.createEmbeddedDocuments("Item", [offGuardEffect]);
                            
                            ChatMessage.create({
                                speaker: ChatMessage.getSpeaker({ actor: attackerActor }),
                                flavor: `<strong>Taunt Penalty Triggered!</strong>`,
                                content: `Because ${attackerActor.name} targeted an ally without including their taunter, they are now <strong>Off-Guard</strong> until the start of their next turn.`
                            });
                        }
                    }
                }
            }
        }
    }

    // ==========================================
    // MODULE 3: THE BEAR ENGINE 
    // ==========================================
    if (context?.type !== 'attack-roll') return;

    const outcome = context?.outcome;
    if (outcome !== 'success' && outcome !== 'criticalSuccess') return;

    const actorToken = canvas.tokens.get(message.speaker?.token);
    const actor = actorToken?.actor || game.actors.get(message.speaker?.actor);
    if (!actor) return;

    if (window.huntedShotActive) return;

    const hasItem = actor.items.some(i => i.slug === 'effect-bear-support');
    const options = context?.options || [];
    const hasOption = options.some(opt => opt.includes('bear-support'));
    
    const hasBearSupport = hasItem || hasOption;
    if (!hasBearSupport) return;

    const targetData = context?.target;
    
    if (!targetData || !targetData.token) {
        console.log('Misc Fixes | Target Sweep Failed: No target token UUID found in the message flags.');
        return;
    } 
    
    const targetId = targetData.token.split('.').pop();
    const targetToken = canvas.tokens.get(targetId);
    
    if (!targetToken) {
        console.log(`Misc Fixes | Target Sweep Failed: Could not find token with ID ${targetId} on the canvas.`);
        return;
    }
    
    console.log(`Misc Fixes | Target locked: ${targetToken.name}. Searching for the bear...`);

    const allMinions = canvas.tokens.placeables.filter(t => {
        const isOwnedByRanger = t.actor?.testUserPermission(game.user, "OWNER");
        const traits = t.actor?.system?.traits?.value || [];
        
        const isMinion = traits.includes('minion');
        const isAnimal = traits.includes('animal');
        
        const isNotTheRanger = t.id !== message.speaker.token;
        return isOwnedByRanger && isMinion && isAnimal && isNotTheRanger;
    });

    if (allMinions.length === 0) {
        console.log('Misc Fixes | Bear Support aborted: No valid animal minions found.');
        return;
    }

    let activeBear = null;
    let successfulDistance = 0;

    for (const candidate of allMinions) {
        const distance = candidate.distanceTo(targetToken);
        const reach = candidate.actor?.system?.attributes?.reach?.base || 5;
        
        if (distance <= reach) {
            activeBear = candidate;
            successfulDistance = distance;
            break; 
        }
    }

    if (!activeBear) {
        console.log(`Misc Fixes | Bear Support aborted: None of the animal minions are within reach of ${targetToken.name}.`);
        return;
    }

    console.log(`Misc Fixes | Ursine accomplice locked on: ${activeBear.name} at a distance of ${successfulDistance}ft. Commencing maul...`);
    
    const bearToken = activeBear;

    const isUpgraded = bearToken.actor.items.some(i => 
        i.slug === 'nimble-animal-companion' || i.slug === 'savage-animal-companion'
    );

    const diceCount = isUpgraded ? '2' : '1';
    const damageFormula = `${diceCount}d8[slashing]`;

    const DamageRoll = CONFIG.Dice.rolls.find(r => r.name === 'DamageRoll') || Roll;
    const damageRoll = await new DamageRoll(damageFormula).evaluate({ async: true });

    await damageRoll.toMessage({
        speaker: ChatMessage.getSpeaker({ token: bearToken.document }),
        flavor: `<div class="pf2e-roll-flavor"><strong>Bear Support: Maul</strong><br>Tearing into the opening!</div>`,
        flags: {
            pf2e: {
                context: {
                    type: 'damage-roll',
                    sourceType: 'attack' 
                }
            }
        }
    });
    
    console.log(`Misc Fixes | Bear mauling executed: ${damageFormula} delivered.`);
});