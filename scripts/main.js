const catapultState = new IntMap();
const activePayloads = [];
let catSmall = null;
let catLarge = null;
let lastSelectedCatapult = null;
let wasTouched = false;

const SMALL_RANGE = 60 * 8;
const LARGE_RANGE = 150 * 8;
const SMALL_MAX_SIZE = 4 * 8;
const LARGE_MAX_SIZE = 6 * 8;

function getCatapultData(build) {
    let pos = build.pos();
    let data = catapultState.get(pos);
    if (data == null) {
        data = { tx: -1, ty: -1, charge: 0, angle: 90 };
        catapultState.put(pos, data);
    }
    return data;
}

function isCatapultBlock(block) {
    if (block == null) return false;
    return block === catSmall || block === catLarge ||
           block.name === "payload-catapults-payload-catapult" ||
           block.name === "payload-catapults-large-payload-catapult";
}

function getCatapultRange(block) {
    if (block === catLarge || (block != null && block.size >= 6)) return LARGE_RANGE;
    return SMALL_RANGE;
}

function getCatapultMaxPayloadSize(block) {
    if (block === catLarge || (block != null && block.size >= 6)) return LARGE_MAX_SIZE;
    return SMALL_MAX_SIZE;
}

function getCatapultReload(block) {
    if (block === catLarge || (block != null && block.size >= 6)) return 120;
    return 90;
}

function isTileNearAnyCore(tx, ty, radiusTiles) {
    let blocked = false;
    if (Vars.state == null || Vars.state.teams == null) return false;
    Vars.state.teams.active.each(data => {
        if (blocked) return;
        data.cores.each(core => {
            if (blocked) return;
            let sz = core.block.size;
            let offset = Math.floor((sz - 1) / 2);
            let minX = core.tileX() - offset - radiusTiles;
            let minY = core.tileY() - offset - radiusTiles;
            let maxX = core.tileX() - offset + sz - 1 + radiusTiles;
            let maxY = core.tileY() - offset + sz - 1 + radiusTiles;

            if (tx >= minX && tx <= maxX && ty >= minY && ty <= maxY) {
                blocked = true;
            }
        });
    });
    return blocked;
}

function canPayloadLandAt(tx, ty, payloadSizeTiles, isUnitPayload, team) {
    if (Vars.world == null) return false;

    if (isUnitPayload) {
        let tile = Vars.world.tile(tx, ty);
        if (tile == null) return false;
        if (tile.solid() && tile.build == null) return false;
        if (tile.floor() != null && tile.floor().isDeep()) return false;
        return true;
    }

    let sz = Math.max(1, payloadSizeTiles);
    let offset = Math.floor((sz - 1) / 2);
    let startX = tx - offset;
    let startY = ty - offset;

    if (startX < 0 || startY < 0 || startX + sz > Vars.world.width() || startY + sz > Vars.world.height()) {
        return false;
    }

    for (let dx = 0; dx < sz; dx++) {
        for (let dy = 0; dy < sz; dy++) {
            let cx = startX + dx;
            let cy = startY + dy;

            if (isTileNearAnyCore(cx, cy, 5)) return false;

            let tile = Vars.world.tile(cx, cy);
            if (tile == null) return false;

            // Природные непроходимые стены / скалы (solid без постройки)
            if (tile.solid() && tile.build == null) return false;

            // Глубокая лава / вода / пустота, на которых нельзя строить
            if (tile.floor() != null && (!tile.floor().placeableOn || tile.floor().isDeep())) return false;

            // Нельзя сносить ядра
            if (tile.build != null && (tile.build instanceof CoreBlock.CoreBuild)) return false;
        }
    }
    return true;
}

function isPointerOverUI() {
    return Core.scene != null && Core.scene.hasMouse();
}

function hideConfigSafe() {
    if (Vars.control != null && Vars.control.input != null && Vars.control.input.config != null) {
        Vars.control.input.config.hideConfig();
    }
}

function trySetCatapultTarget(catBuild, worldPos) {
    if (catBuild == null || !catBuild.isValid() || worldPos == null) return false;
    let tx = World.toTile(worldPos.x);
    let ty = World.toTile(worldPos.y);
    if (tx < 0 || ty < 0 || tx >= Vars.world.width() || ty >= Vars.world.height()) return false;

    let wx = tx * 8 + 4;
    let wy = ty * 8 + 4;

    if (Vars.world.build(tx, ty) === catBuild) return false;

    let checkSize = 1;
    let isUnit = false;
    if (catBuild.payload != null) {
        if (catBuild.payload instanceof UnitPayload) {
            isUnit = true;
        } else if (catBuild.payload instanceof BuildPayload) {
            checkSize = catBuild.payload.block().size;
        } else {
            checkSize = Math.max(1, Math.round(catBuild.payload.size() / 8));
        }
    }

    if (!canPayloadLandAt(tx, ty, checkSize, isUnit, catBuild.team)) {
        Fx.breakBlock.at(wx, wy, checkSize);
        Sounds.uiBack.at(wx, wy);
        return false;
    }

    let rng = getCatapultRange(catBuild.block);
    if (Mathf.within(catBuild.x, catBuild.y, wx, wy, rng)) {
        let st = getCatapultData(catBuild);
        st.tx = tx;
        st.ty = ty;
        Fx.placeBlock.at(wx, wy, checkSize);
        Sounds.click.at(wx, wy);
        return true;
    } else {
        Fx.breakBlock.at(wx, wy, 1);
        Sounds.uiBack.at(wx, wy);
        return false;
    }
}

function updateInFlightBuilding(build, x, y, delta) {
    if (build == null) return;
    build.set(x, y);

    let isReactor = (build.block != null && build.block.name == "thorium-reactor");
    if (!isReactor && typeof NuclearReactor !== "undefined") {
        isReactor = (build instanceof NuclearReactor.NuclearReactorBuild) || (build.block instanceof NuclearReactor);
    }

    if (isReactor) {
        let block = build.block;
        let hasFuel = build.items != null && build.items.get(Items.thorium) > 0;
        let hasCoolant = build.liquids != null && build.liquids.currentAmount() > 0.01;

        if (hasFuel) {
            let heating = (block.heating != null) ? block.heating : 0.01;
            build.heat += delta * heating;

            if (hasCoolant) {
                let coolantAmount = build.liquids.currentAmount();
                let maxCool = Math.min(coolantAmount, 0.25 * delta);
                build.liquids.remove(build.liquids.current(), maxCool);
                build.heat = Math.max(0, build.heat - maxCool * 0.08);
            }

            if (build.heat > 0.5 && Mathf.chanceDelta(build.heat * 0.4)) {
                Fx.reactorsmoke.at(x + Mathf.range(4), y + Mathf.range(4));
            }

            if (build.heat >= 1.0) {
                build.kill();
            }
        }
    }
}

function landPayloadSafe(p, destX, destY, tx, ty, team) {
    Fx.impactReactorExplosion.at(destX, destY, 0.35);
    if (Blocks.largePayloadMassDriver != null && Blocks.largePayloadMassDriver.receiveSound != null) {
        Blocks.largePayloadMassDriver.receiveSound.at(destX, destY);
    } else {
        Sounds.place.at(destX, destY);
    }

    let targetBuild = Vars.world.build(tx, ty);

    if (targetBuild != null && targetBuild.team == team && !isCatapultBlock(targetBuild.block)) {
        if (targetBuild.acceptPayload(targetBuild, p)) {
            p.set(targetBuild.x, targetBuild.y, targetBuild.rotdeg());
            targetBuild.handlePayload(targetBuild, p);
            return;
        }
    }

    if (p instanceof UnitPayload) {
        let unit = p.unit;
        unit.set(destX, destY);
        unit.team = team;
        if (!unit.isAdded()) {
            unit.add();
        }
        Fx.spawn.at(destX, destY);
        return;
    }

    if (p instanceof BuildPayload) {
        let block = p.block();
        let savedBuild = p.build;
        let rot = (savedBuild != null) ? savedBuild.rotation : 0;

        if (!canPayloadLandAt(tx, ty, block.size, false, team)) {
            Fx.breakBlock.at(destX, destY, block.size);
            Sounds.uiBack.at(destX, destY);
            return;
        }

        let offset = Math.floor((block.size - 1) / 2);
        let placeX = tx - offset;
        let placeY = ty - offset;

        for (let dx = 0; dx < block.size; dx++) {
            for (let dy = 0; dy < block.size; dy++) {
                let checkTile = Vars.world.tile(placeX + dx, placeY + dy);
                if (checkTile != null && checkTile.build != null) {
                    if (!(checkTile.build instanceof CoreBlock.CoreBuild)) {
                        checkTile.build.kill();
                    }
                }
            }
        }

        let targetTile = Vars.world.tile(placeX, placeY);
        if (targetTile != null) {
            if (savedBuild != null) {
                savedBuild.team = team;
                savedBuild.rotation = rot;
                targetTile.setBlock(block, team, rot, () => savedBuild);
                savedBuild.set(targetTile.drawx(), targetTile.drawy());
                savedBuild.updateProximity();
            } else {
                targetTile.setBlock(block, team, rot);
            }
            Fx.placeBlock.at(targetTile.drawx(), targetTile.drawy(), block.size);
        }
    }
}

Events.on(WorldLoadEvent, () => {
    catapultState.clear();
    activePayloads.length = 0;
    lastSelectedCatapult = null;
    wasTouched = false;
});

Events.run(Trigger.update, () => {
    if (Vars.state == null || !Vars.state.isGame()) return;

    let selected = null;
    if (Vars.control != null && Vars.control.input != null && Vars.control.input.config != null) {
        selected = Vars.control.input.config.getSelected();
    }

    let currentCat = (selected != null && isCatapultBlock(selected.block)) ? selected : null;
    if (currentCat != null) {
        lastSelectedCatapult = currentCat;
    }

    let isTouched = Core.input.isTouched();
    let overUI = isPointerOverUI();

    if (isTouched && !wasTouched) {
        let activeCat = currentCat != null ? currentCat : lastSelectedCatapult;
        if (activeCat != null && activeCat.isValid() && !overUI) {
            let worldPos = Core.input.mouseWorld();
            let tappedBuild = Vars.world.buildWorld(worldPos.x, worldPos.y);

            if (tappedBuild === activeCat) {
                lastSelectedCatapult = null;
                hideConfigSafe();
            } else if (tappedBuild != null && isCatapultBlock(tappedBuild.block)) {
                lastSelectedCatapult = tappedBuild;
            } else {
                trySetCatapultTarget(activeCat, worldPos);
                lastSelectedCatapult = null;
                hideConfigSafe();
            }
        } else if (overUI && currentCat == null) {
            lastSelectedCatapult = null;
        }
    }
    wasTouched = isTouched;

    if (Vars.state.isPaused()) return;
    let dt = Time.delta;

    Groups.build.each(build => {
        if (!isCatapultBlock(build.block)) return;

        let st = getCatapultData(build);

        if (build.payload == null) {
            let maxSz = getCatapultMaxPayloadSize(build.block);
            for (let dir = 0; dir < 4; dir++) {
                let side = build.nearby(dir);
                if (side == null || side.team != build.team || isCatapultBlock(side.block)) continue;

                let sidePayload = side.getPayload();
                if (sidePayload == null && side.payload != null) {
                    sidePayload = side.payload;
                }

                if (sidePayload != null && sidePayload.size() <= maxSz + 0.01) {
                    let taken = side.takePayload();
                    if (taken == null && side.payload != null) {
                        taken = side.payload;
                        side.payload = null;
                    }

                    if (taken != null) {
                        build.payload = taken;
                        taken.set(build.x, build.y, st.angle);
                        break;
                    }
                }
            }
        } else {
            build.payload.set(build.x, build.y, st.angle);
            if (build.payVector != null) {
                build.payVector.set(0, 0);
            }
        }

        if (st.tx >= 0 && st.ty >= 0) {
            let checkSize = 1;
            let isUnit = false;
            if (build.payload != null) {
                if (build.payload instanceof UnitPayload) {
                    isUnit = true;
                } else if (build.payload instanceof BuildPayload) {
                    checkSize = build.payload.block().size;
                } else {
                    checkSize = Math.max(1, Math.round(build.payload.size() / 8));
                }
            }

            if (!canPayloadLandAt(st.tx, st.ty, checkSize, isUnit, build.team)) {
                st.tx = -1;
                st.ty = -1;
                return;
            }

            let wx = st.tx * 8 + 4;
            let wy = st.ty * 8 + 4;
            let aim = Angles.angle(build.x, build.y, wx, wy);
            st.angle = Angles.moveToward(st.angle, aim, 4 * build.edelta());

            let hasPayload = (build.payload != null);
            let hasPower = (build.efficiency > 0.01) || (build.power != null && build.power.status > 0.01);

            if (hasPayload && hasPower) {
                st.charge += build.edelta();
                let reloadReq = getCatapultReload(build.block);
                if (st.charge >= reloadReq && Angles.within(st.angle, aim, 8)) {
                    let p = build.payload;
                    build.payload = null;
                    st.charge = 0;

                    let dist = Mathf.dst(build.x, build.y, wx, wy);
                    let flightTime = Math.max(30, dist / 6.0);

                    Fx.shootBig.at(build.x, build.y, st.angle);
                    if (Blocks.largePayloadMassDriver != null && Blocks.largePayloadMassDriver.shootSound != null) {
                        Blocks.largePayloadMassDriver.shootSound.at(build.x, build.y);
                    } else {
                        Sounds.place.at(build.x, build.y);
                    }

                    activePayloads.push({
                        payload: p,
                        startX: build.x,
                        startY: build.y,
                        destX: wx,
                        destY: wy,
                        dist: dist,
                        flightTime: flightTime,
                        elapsed: 0,
                        tx: st.tx,
                        ty: st.ty,
                        team: build.team
                    });
                }
            }
        }
    });

    for (let i = activePayloads.length - 1; i >= 0; i--) {
        let proj = activePayloads[i];
        proj.elapsed += dt;

        let progress = Mathf.clamp(proj.elapsed / proj.flightTime);
        let curX = Mathf.lerp(proj.startX, proj.destX, progress);
        let curY = Mathf.lerp(proj.startY, proj.destY, progress);

        let p = proj.payload;
        p.set(curX, curY, proj.elapsed * 4);

        if (p instanceof BuildPayload && p.build != null) {
            updateInFlightBuilding(p.build, curX, curY, dt);
            if (p.build.health <= 0 || p.build.dead) {
                activePayloads.splice(i, 1);
                continue;
            }
        }

        if (progress >= 1) {
            activePayloads.splice(i, 1);
            landPayloadSafe(p, proj.destX, proj.destY, proj.tx, proj.ty, proj.team);
        }
    }
});

Events.run(Trigger.draw, () => {
    if (Vars.state == null || !Vars.state.isGame()) return;

    let erekirDriver = Blocks.largePayloadMassDriver;
    let baseRegion = (erekirDriver != null && erekirDriver.baseRegion != null && erekirDriver.baseRegion.found()) ? erekirDriver.baseRegion : null;
    let topRegion = (erekirDriver != null && erekirDriver.region != null && erekirDriver.region.found()) ? erekirDriver.region : null;

    Groups.build.each(build => {
        if (!isCatapultBlock(build.block)) return;
        let st = getCatapultData(build);
        let reloadReq = getCatapultReload(build.block);
        let exactSize = build.block.size * 8;

        if (baseRegion != null) {
            Draw.z(Layer.block);
            Draw.rect(baseRegion, build.x, build.y, exactSize, exactSize);
        }

        if (build.payload != null) {
            Draw.z(Layer.blockOver - 0.1);
            build.payload.set(build.x, build.y, st.angle);
            build.payload.draw();
        }

        if (topRegion != null) {
            Draw.z(Layer.blockOver);
            let recoil = (st.charge / reloadReq) * 3.0;
            let bx = build.x - Angles.trnsx(st.angle, recoil);
            let by = build.y - Angles.trnsy(st.angle, recoil);
            Draw.rect(topRegion, bx, by, exactSize, exactSize, st.angle - 90);
        }
    });

    let selected = null;
    if (Vars.control != null && Vars.control.input != null && Vars.control.input.config != null) {
        selected = Vars.control.input.config.getSelected();
    }
    let drawCat = (selected != null && isCatapultBlock(selected.block)) ? selected : lastSelectedCatapult;

    if (drawCat != null && drawCat.isValid()) {
        let st = getCatapultData(drawCat);
        let rng = getCatapultRange(drawCat.block);
        Draw.z(Layer.overlayUI);
        Drawf.dashCircle(drawCat.x, drawCat.y, rng, Pal.accent);

        Vars.state.teams.active.each(data => {
            data.cores.each(core => {
                if (Mathf.within(drawCat.x, drawCat.y, core.x, core.y, rng + 120)) {
                    let zoneRadius = (core.block.size * 0.5 + 5) * 8;
                    Drawf.dashRect(Pal.remove, core.x - zoneRadius, core.y - zoneRadius, zoneRadius * 2, zoneRadius * 2);
                }
            });
        });

        if (st.tx >= 0 && st.ty >= 0) {
            let wx = st.tx * 8 + 4;
            let wy = st.ty * 8 + 4;
            let targetBuild = Vars.world.build(st.tx, st.ty);
            let sz = (targetBuild != null) ? targetBuild.block.size : (drawCat.payload != null ? Math.ceil(drawCat.payload.size() / 8) : 2);

            Drawf.square(wx, wy, sz * 4 + 2, 45, Pal.accent);
            Drawf.line(Pal.accent, drawCat.x, drawCat.y, wx, wy);
        }
        Draw.reset();
    }

    for (let i = 0; i < activePayloads.length; i++) {
        let proj = activePayloads[i];
        let progress = Mathf.clamp(proj.elapsed / proj.flightTime);
        let curX = Mathf.lerp(proj.startX, proj.destX, progress);
        let curY = Mathf.lerp(proj.startY, proj.destY, progress);
        let scale = 1.0 + Math.sin(progress * Math.PI) * 0.5;
        let rot = proj.elapsed * 4;
        let p = proj.payload;

        Draw.z(Layer.flyingUnit + 5);
        if (p instanceof BuildPayload) {
            let reg = p.block().fullIcon;
            if (reg != null && reg.found()) {
                let sz = p.block().size * 8 * scale;
                Draw.rect(reg, curX, curY, sz, sz, rot);
            } else {
                p.set(curX, curY, rot);
                p.draw();
            }
        } else if (p instanceof UnitPayload) {
            let reg = p.unit.type.fullIcon;
            if (reg != null && reg.found()) {
                let w = reg.width * reg.scl() * scale;
                let h = reg.height * reg.scl() * scale;
                Draw.rect(reg, curX, curY, w, h, rot - 90);
            } else {
                p.set(curX, curY, rot);
                p.draw();
            }
        } else {
            p.set(curX, curY, rot);
            p.draw();
        }
    }
});

Events.on(ClientLoadEvent, () => {
    catSmall = Vars.content.block("payload-catapults-payload-catapult");
    catLarge = Vars.content.block("payload-catapults-large-payload-catapult");

    let erekirDriver = Blocks.largePayloadMassDriver;
    if (erekirDriver != null) {
        if (catSmall != null) {
            let reg4 = new TextureRegion(erekirDriver.region);
            reg4.width = 128;
            reg4.height = 128;
            catSmall.region = reg4;
            catSmall.inRegion = Core.atlas.find("clear");
            catSmall.outRegion = Core.atlas.find("clear");
            catSmall.topRegion = Core.atlas.find("clear");
            catSmall.fullIcon = erekirDriver.fullIcon;
            catSmall.uiIcon = erekirDriver.uiIcon;
        }
        if (catLarge != null) {
            let reg6 = new TextureRegion(erekirDriver.region);
            reg6.width = 192;
            reg6.height = 192;
            catLarge.region = reg6;
            catLarge.inRegion = Core.atlas.find("clear");
            catLarge.outRegion = Core.atlas.find("clear");
            catLarge.topRegion = Core.atlas.find("clear");
            catLarge.fullIcon = erekirDriver.fullIcon;
            catLarge.uiIcon = erekirDriver.uiIcon;
        }
    }

    let ductNode = TechTree.all.find(n => n.content == Blocks.duct);
    if (ductNode != null && catSmall != null) {
        let catNode1 = TechTree.all.find(n => n.content == catSmall);
        if (catNode1 != null) {
            ductNode.children.remove(catNode1);
            ductNode.children.add(catNode1);
        }
    }

    let coreUnits = [UnitTypes.evoke, UnitTypes.incite, UnitTypes.emanate];
    for (let i = 0; i < coreUnits.length; i++) {
        let u = coreUnits[i];
        if (u == null) continue;
        if (u.mineTier < 3) u.mineTier = 3;
        if (u.mineSpeed <= 0) u.mineSpeed = 6.5;
        if (u.mineRange <= 0) u.mineRange = 70;
        u.mineFloor = true;
        u.mineWalls = true;

        if (u.mineItems != null) {
            let extraItems = [Items.copper, Items.lead, Items.titanium, Items.thorium, Items.coal, Items.sand, Items.beryllium, Items.graphite];
            for (let j = 0; j < extraItems.length; j++) {
                if (!u.mineItems.contains(extraItems[j])) {
                    u.mineItems.add(extraItems[j]);
                }
            }
        }
    }

    Vars.content.units().each(u => {
        if (u != null && u.mineTier > 0 && u.mineItems != null) {
            if (!u.mineItems.contains(Items.copper)) u.mineItems.add(Items.copper);
            if (!u.mineItems.contains(Items.lead)) u.mineItems.add(Items.lead);
        }
    });

    if (Planets.erekir != null && Planets.erekir.hiddenItems != null) {
        Planets.erekir.hiddenItems.remove(Items.copper);
        Planets.erekir.hiddenItems.remove(Items.lead);
        Planets.erekir.hiddenItems.remove(Items.titanium);
        Planets.erekir.hiddenItems.remove(Items.thorium);
        Planets.erekir.hiddenItems.remove(Items.coal);
        Planets.erekir.hiddenItems.remove(Items.metaglass);
        Planets.erekir.hiddenItems.remove(Items.plastanium);
        Planets.erekir.hiddenItems.remove(Items.surgeAlloy);
        Planets.erekir.hiddenItems.remove(Items.phaseFabric);
        Planets.erekir.hiddenItems.remove(Items.scrap);
    }
});
