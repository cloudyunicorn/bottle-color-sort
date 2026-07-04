'use client';

import React, { useEffect, useRef } from 'react';
import {
  Engine,
  Scene,
  Vector3,
  Color3,
  Color4,
  HemisphericLight,
  PointLight,
  DirectionalLight,
  MeshBuilder,
  StandardMaterial,
  PBRMaterial,
  GlowLayer,
  Curve3,
  ParticleSystem,
  Texture,
  PointerEventTypes,
  ArcRotateCamera,
  Mesh
} from '@babylonjs/core';
import { BoardState, isValidPour, executePour } from '../utils/gameLogic';
import { playClickSound, playPourSound } from '../utils/sound';

interface BabylonGameProps {
  board: BoardState;
  selectedBottle: number | null;
  onBottleClick: (idx: number) => void;
  isAnimating: boolean;
  setIsAnimating: (animating: boolean) => void;
  onMoveComplete: (nextBoard: BoardState, fromIdx: number) => void;
  isMuted: boolean;
}

// ── Design Constants ──
const TUBE_RADIUS = 0.44;
const TUBE_BODY_HEIGHT = 1.8;
const TUBE_NECK_HEIGHT = 0.25;
const LAYER_HEIGHT = 0.45;
const FLUID_SCALE = 0.95;
const BOTTLE_CORNER_RADIUS = 0.08;

// Parse Hex to Color3
function getHexColor3(hex: string): Color3 {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  return new Color3(r, g, b);
}

// Group consecutive identical colors to remove horizontal seams/lines
function groupAdjacentColors(colors: string[]) {
  const groups: { color: string; startIdx: number; count: number }[] = [];
  if (colors.length === 0) return groups;

  let current = colors[0];
  let startIdx = 0;
  let count = 1;

  for (let i = 1; i < colors.length; i++) {
    if (colors[i] === current) {
      count++;
    } else {
      groups.push({ color: current, startIdx, count });
      current = colors[i];
      startIdx = i;
      count = 1;
    }
  }
  groups.push({ color: current, startIdx, count });
  return groups;
}

export default function BabylonGame({
  board,
  selectedBottle,
  onBottleClick,
  isAnimating,
  setIsAnimating,
  onMoveComplete,
  isMuted,
}: BabylonGameProps) {
  const containerRef = useRef<HTMLCanvasElement>(null);
  const setupLayoutRef = useRef<() => void>(() => {});
  const stateRef = useRef({ board, selectedBottle, isAnimating, isMuted });

  useEffect(() => {
    stateRef.current = { board, selectedBottle, isAnimating, isMuted };
  }, [board, selectedBottle, isAnimating, isMuted]);

  // Re-run setupLayout only when board state updates (e.g. after a pour is completed)
  useEffect(() => {
    if (setupLayoutRef.current) {
      setupLayoutRef.current();
    }
  }, [board]);

  useEffect(() => {
    if (!containerRef.current) return;

    const canvas = containerRef.current;
    const engine = new Engine(canvas, true, { preserveDrawingBuffer: true, stencil: true });
    const scene = new Scene(engine);
    scene.clearColor = new Color4(0, 0, 0, 0); // Transparent canvas to show CSS bg

    // ── 1. Camera & Lights ──
    const camera = new ArcRotateCamera('camera', -Math.PI / 2, Math.PI / 2, 9.0, new Vector3(0, 0, 0), scene);
    camera.mode = ArcRotateCamera.ORTHOGRAPHIC_CAMERA;

    // Direct lighting & glows
    const hemiLight = new HemisphericLight('hemiLight', new Vector3(0, 1, 0), scene);
    hemiLight.intensity = 0.75;
    hemiLight.diffuse = new Color3(1, 1, 1);

    const dirLight = new DirectionalLight('dirLight', new Vector3(0.5, -1, 0.5), scene);
    dirLight.intensity = 1.2;

    const violetGlow = new PointLight('violetGlow', new Vector3(0, 1.5, -2.5), scene);
    violetGlow.intensity = 4.0;
    violetGlow.diffuse = getHexColor3('#8b5cf6');

    const goldGlow = new PointLight('goldGlow', new Vector3(0, -2.0, -1.5), scene);
    goldGlow.intensity = 3.0;
    goldGlow.diffuse = getHexColor3('#f59e0b');

    // Glow layer for glass only (fluids excluded below)
    const glowLayer = new GlowLayer('glow', scene);
    glowLayer.intensity = 0.65;

    // ── 2. Materials ──
    const glassMat = new PBRMaterial('glassMat', scene);
    glassMat.alpha = 0.18;
    glassMat.indexOfRefraction = 1.45;
    glassMat.roughness = 0.05;
    glassMat.metallic = 0.05;
    glassMat.albedoColor = new Color3(1, 1, 1);

    // Track all fluid meshes to exclude from colored lights
    const fluidMeshes: any[] = [];

    // ── 3. Layout Configuration ──
    let bottleRoots: any[] = [];
    let basePositions: Vector3[] = [];
    let hoveredIndex = -1;

    // Tracking animations
    let activeAnim: {
      fromIdx: number;
      toIdx: number;
      phase: 'lift' | 'move' | 'tilt' | 'pour' | 'untilt' | 'return';
      progress: number;
      pourAmount: number;
      color: string;
      startPos: Vector3;
      targetPos: Vector3;
      liftedY: number;
      streamMesh?: any;
      particleSystem?: ParticleSystem;
    } | null = null;

    // Spring variables
    const bottleSprings: { y: number; vy: number; scale: number; scaleV: number }[] = [];

    function setupLayout() {
      setupLayoutRef.current = setupLayout;
      // Save old base positions to adjust spring targets relatively
      const oldBasePositions = [...basePositions];
      bottleRoots.forEach((root) => root.dispose());
      bottleRoots = [];
      basePositions = [];
      fluidMeshes.length = 0;
      // Reset excluded meshes on colored lights
      violetGlow.excludedMeshes = [];
      goldGlow.excludedMeshes = [];

      const currentBoard = stateRef.current.board;
      const count = currentBoard.length;
      if (count === 0) return;

      const rows = count > 5 ? 2 : 1;
      const cols = rows === 2 ? Math.ceil(count / 2) : count;

      // Fit camera dimensions to aspect ratio
      const aspect = canvas.clientWidth / canvas.clientHeight;
      const zoom = 5.2;
      camera.orthoLeft = -zoom * aspect;
      camera.orthoRight = zoom * aspect;
      camera.orthoTop = zoom;
      camera.orthoBottom = -zoom;

      const xSpacing = aspect < 1 ? 1.4 : 1.65;
      const ySpacing = 3.0;

      for (let i = 0; i < count; i++) {
        const row = rows === 2 && i >= cols ? 1 : 0;
        const col = rows === 2 && i >= cols ? i - cols : i;
        const colsInRow = row === 1 ? count - cols : cols;
        const rowXStart = -((colsInRow - 1) * xSpacing) / 2;

        const posX = rowXStart + col * xSpacing;
        const posY = rows === 1 ? -0.5 : 1.2 - row * ySpacing;
        const basePos = new Vector3(posX, posY, 0);
        basePositions.push(basePos);

        const oldBasePos = oldBasePositions[i];
        if (!bottleSprings[i]) {
          bottleSprings[i] = { y: basePos.y, vy: 0, scale: 1, scaleV: 0 };
        } else if (oldBasePos) {
          const diffY = basePos.y - oldBasePos.y;
          bottleSprings[i].y += diffY;
        } else {
          bottleSprings[i].y = basePos.y;
          bottleSprings[i].vy = 0;
        }

        // Root node
        const bottleRoot = MeshBuilder.CreateBox(`bottle_${i}`, { size: 0.01 }, scene);
        bottleRoot.position.copyFrom(basePos);
        bottleRoot.position.y = bottleSprings[i].y;
        bottleRoot.isVisible = false;

        // Pivot pivot node at the mouth center
        const pivotNode = MeshBuilder.CreateBox(`pivot_${i}`, { size: 0.01 }, scene);
        pivotNode.position.set(0, TUBE_BODY_HEIGHT + TUBE_NECK_HEIGHT, 0);
        pivotNode.parent = bottleRoot;
        pivotNode.isVisible = false;

        // Visual offset mesh node
        const visualsNode = MeshBuilder.CreateBox(`visuals_${i}`, { size: 0.01 }, scene);
        visualsNode.position.set(0, -(TUBE_BODY_HEIGHT + TUBE_NECK_HEIGHT), 0);
        visualsNode.parent = pivotNode;
        visualsNode.isVisible = false;

        // ── A. Build Glass Tube ──
        const glassCylinder = MeshBuilder.CreateCylinder(`glass_${i}`, {
          height: TUBE_BODY_HEIGHT,
          diameter: TUBE_RADIUS * 2,
          tessellation: 32,
          cap: Mesh.NO_CAP,
        }, scene);
        glassCylinder.position.y = TUBE_BODY_HEIGHT / 2;
        glassCylinder.material = glassMat;
        glassCylinder.parent = visualsNode;

        const glassNeck = MeshBuilder.CreateCylinder(`neck_${i}`, {
          height: TUBE_NECK_HEIGHT,
          diameterTop: TUBE_RADIUS * 1.5,
          diameterBottom: TUBE_RADIUS * 2,
          tessellation: 32,
          cap: Mesh.NO_CAP,
        }, scene);
        glassNeck.position.y = TUBE_BODY_HEIGHT + TUBE_NECK_HEIGHT / 2;
        glassNeck.material = glassMat;
        glassNeck.parent = visualsNode;

        const glassLip = MeshBuilder.CreateTorus(`lip_${i}`, {
          diameter: TUBE_RADIUS * 1.5,
          thickness: 0.04,
          tessellation: 32,
        }, scene);
        glassLip.position.y = TUBE_BODY_HEIGHT + TUBE_NECK_HEIGHT;
        glassLip.material = glassMat;
        glassLip.parent = visualsNode;

        // Rounded shallow bottom dome
        const glassBottom = MeshBuilder.CreateSphere(`bottom_${i}`, {
          diameter: TUBE_RADIUS * 2,
          slice: 0.5,
          segments: 32,
        }, scene);
        glassBottom.rotation.x = Math.PI;
        glassBottom.scaling.y = 0.35; // Shallow dome
        glassBottom.material = glassMat;
        glassBottom.parent = visualsNode;

        // ── B. Fill Liquids ──
        const colors = currentBoard[i];
        const colorGroups = groupAdjacentColors(colors);

        colorGroups.forEach((group) => {
          const color3 = getHexColor3(group.color);

          const fluidMat = new PBRMaterial(`fluidMat_${i}_${group.startIdx}`, scene);
          fluidMat.albedoColor = color3;
          fluidMat.emissiveColor = Color3.Black();
          fluidMat.roughness = 0.9;
          fluidMat.metallic = 0.0;
          fluidMat.alpha = 0.95;

          const liquidRadius = TUBE_RADIUS * FLUID_SCALE;
          const layerCylinder = MeshBuilder.CreateCylinder(`layer_${i}_${group.startIdx}`, {
            height: group.count * LAYER_HEIGHT,
            diameter: liquidRadius * 2,
            tessellation: 32,
          }, scene);
          layerCylinder.name = `layer_${group.startIdx}`;
          layerCylinder.position.y = group.startIdx * LAYER_HEIGHT + (group.count * LAYER_HEIGHT) / 2;
          layerCylinder.material = fluidMat;
          layerCylinder.parent = visualsNode;

          fluidMeshes.push(layerCylinder);
          violetGlow.excludedMeshes.push(layerCylinder);
          goldGlow.excludedMeshes.push(layerCylinder);
          glowLayer.addExcludedMesh(layerCylinder);

          if (group.startIdx === 0) {
            const layerBottom = MeshBuilder.CreateSphere(`layerBottom_${i}`, {
              diameter: liquidRadius * 2,
              slice: 0.5,
              segments: 32,
            }, scene);
            layerBottom.name = `layer_0_cap`;
            layerBottom.rotation.x = Math.PI;
            layerBottom.scaling.y = 0.35; // Match glass dome scale
            layerBottom.material = fluidMat;
            layerBottom.parent = visualsNode;

            fluidMeshes.push(layerBottom);
            violetGlow.excludedMeshes.push(layerBottom);
            goldGlow.excludedMeshes.push(layerBottom);
            glowLayer.addExcludedMesh(layerBottom);
          }
        });

        // ── C. Interactive Tap Target ──
        const hitTarget = MeshBuilder.CreateCylinder(`hit_${i}`, {
          height: TUBE_BODY_HEIGHT + TUBE_NECK_HEIGHT + 0.2,
          diameter: TUBE_RADIUS * 2.8,
          tessellation: 16,
        }, scene);
        hitTarget.position.y = (TUBE_BODY_HEIGHT + TUBE_NECK_HEIGHT) / 2;
        hitTarget.parent = visualsNode;
        // Invisible hit target
        const hitMat = new StandardMaterial(`hitMat_${i}`, scene);
        hitMat.alpha = 0.0;
        hitTarget.material = hitMat;
        hitTarget.metadata = { bottleIndex: i };

        // ── D. Hover Glow Ring ──
        const hoverRing = MeshBuilder.CreateDisc(`hoverRing_${i}`, {
          radius: TUBE_RADIUS * 1.3,
          tessellation: 32,
        }, scene);
        hoverRing.rotation.x = Math.PI / 2;
        hoverRing.position.y = -0.02;
        hoverRing.parent = visualsNode;

        const hoverMat = new StandardMaterial(`hoverMat_${i}`, scene);
        hoverMat.diffuseColor = getHexColor3('#8b5cf6');
        hoverMat.emissiveColor = getHexColor3('#8b5cf6');
        hoverMat.alpha = 0.0; // Hidden by default
        hoverRing.material = hoverMat;
        hoverRing.name = 'hover_ring';



        bottleRoots.push(bottleRoot);
      }
    }

    setupLayout();

    // Resize behavior
    window.addEventListener('resize', setupLayout);

    // ── 4. Pour Animation Setup ──
    function runPourAnimation(fromIdx: number, toIdx: number) {
      if (activeAnim) return;

      const currentBoard = stateRef.current.board;
      const srcColors = [...currentBoard[fromIdx]];
      const tgtColors = [...currentBoard[toIdx]];
      const colorHex = srcColors[srcColors.length - 1];

      const maxPour = 4 - tgtColors.length;
      let pourAmount = 0;
      for (let i = srcColors.length - 1; i >= 0; i--) {
        if (srcColors[i] === colorHex && pourAmount < maxPour) pourAmount++;
        else break;
      }

      setIsAnimating(true);

      const srcPos = basePositions[fromIdx].clone();
      const tgtPos = basePositions[toIdx].clone();
      const isLeft = srcPos.x < tgtPos.x;

      const totalTubeH = TUBE_BODY_HEIGHT + TUBE_NECK_HEIGHT;
      const neckRadius = TUBE_RADIUS * 0.75;
      const tiltAngle = isLeft ? -1.65 : 1.65;

      const localLipX = tiltAngle < 0 ? neckRadius : -neckRadius;
      const lipOffsetX = localLipX * Math.cos(tiltAngle);
      const lipOffsetY = localLipX * Math.sin(tiltAngle);

      // Target position for the lip: over the target bottle opening
      const targetLipX = tgtPos.x + (isLeft ? -0.22 : 0.22);
      const targetLipY = tgtPos.y + totalTubeH + 0.08;

      const targetPivotX = targetLipX - lipOffsetX;
      const targetPivotY = targetLipY - totalTubeH - lipOffsetY;
      const targetPivotZ = -0.5;

      activeAnim = {
        fromIdx,
        toIdx,
        phase: 'lift',
        progress: 0,
        pourAmount,
        color: colorHex,
        startPos: srcPos,
        targetPos: new Vector3(targetPivotX, targetPivotY, targetPivotZ),
        liftedY: srcPos.y + 0.9,
      };
    }

    // ── 5. Input Pointer Event Observer ──
    const pointerObserver = scene.onPointerObservable.add((pointerInfo) => {
      const currentBoard = stateRef.current.board;

      if (pointerInfo.type === PointerEventTypes.POINTERMOVE) {
        if (stateRef.current.isAnimating || activeAnim) {
          hoveredIndex = -1;
          return;
        }
        const pickResult = scene.pick(scene.pointerX, scene.pointerY);
        if (pickResult.hit && pickResult.pickedMesh && pickResult.pickedMesh.metadata) {
          hoveredIndex = pickResult.pickedMesh.metadata.bottleIndex;
        } else {
          hoveredIndex = -1;
        }
      }

      if (pointerInfo.type === PointerEventTypes.POINTERDOWN) {
        const isCurrentlyPouring = activeAnim !== null;
        
        const actualPick = scene.pick(scene.pointerX, scene.pointerY);

        if (actualPick.hit && actualPick.pickedMesh && actualPick.pickedMesh.metadata) {
          const idx = actualPick.pickedMesh.metadata.bottleIndex;

          // Block clicking on bottles currently involved in the active pour animation
          if (activeAnim && (activeAnim.fromIdx === idx || activeAnim.toIdx === idx)) {
            return;
          }

          // Scale bounce trigger (soft subtle compression)
          if (bottleSprings[idx]) {
            bottleSprings[idx].scaleV = -0.6;
          }

          const fromIdx = stateRef.current.selectedBottle;
          if (fromIdx === null) {
            if (currentBoard[idx].length > 0) {
              if (!stateRef.current.isMuted) playClickSound();
              onBottleClick(idx);
            }
          } else if (fromIdx === idx) {
            if (!stateRef.current.isMuted) playClickSound();
            onBottleClick(-1);
          } else if (isValidPour(currentBoard, fromIdx, idx)) {
            if (isCurrentlyPouring) {
              // Block starting a new pour, but allow changing selection to the clicked bottle
              if (currentBoard[idx].length > 0) {
                if (!stateRef.current.isMuted) playClickSound();
                onBottleClick(idx);
              }
            } else {
              if (!stateRef.current.isMuted) playClickSound();
              runPourAnimation(fromIdx, idx);
            }
          } else {
            if (!stateRef.current.isMuted) playClickSound();
            if (currentBoard[idx].length > 0) {
              onBottleClick(idx);
            } else {
              onBottleClick(-1);
            }
          }
        } else {
          // Deselect on empty space click
          const fromIdx = stateRef.current.selectedBottle;
          if (fromIdx !== null) {
            if (!stateRef.current.isMuted) playClickSound();
            onBottleClick(-1);
          }
        }
      }
    });

    // ── 6. Render & Logic Tick Loop ──
    let elapsed = 0;

    scene.onBeforeRenderObservable.add(() => {
      const delta = scene.getEngine().getDeltaTime() / 1000;
      elapsed += delta;

      // ── Spring physics & Hover rings update ──
      bottleRoots.forEach((bottle, i) => {
        const spring = bottleSprings[i];
        if (!spring) return;

        // Skip the pouring bottle
        if (activeAnim && activeAnim.fromIdx === i) return;

        const isSelected = stateRef.current.selectedBottle === i;
        const targetY = isSelected
          ? basePositions[i].y + 0.22
          : basePositions[i].y;

        const stiffness = 60;
        const damping = 15;
        const forceY = stiffness * (targetY - spring.y) - damping * spring.vy;
        spring.vy += forceY * delta;
        spring.y += spring.vy * delta;
        bottle.position.y = spring.y;

        // Bring selected bottle forward along Z axis (closer to camera)
        const targetZ = isSelected ? -0.3 : 0.0;
        bottle.position.z += (targetZ - bottle.position.z) * 0.15;

        // Scale punch trigger (subtle return spring)
        const scaleStiffness = 100;
        const scaleDamping = 16;
        const forceScale = scaleStiffness * (1.0 - spring.scale) - scaleDamping * spring.scaleV;
        spring.scaleV += forceScale * delta;
        spring.scale += spring.scaleV * delta;
        bottle.scaling.setAll(spring.scale);

        // Hover Ring Visibility
        const visualNode = bottle.getChildren()[0]?.getChildren()[0];
        if (visualNode) {
          const hoverRing = visualNode.getChildren().find((c: any) => c.name === 'hover_ring');
          if (hoverRing && hoverRing.material) {
            const targetOpacity = (hoveredIndex === i || isSelected) ? 0.35 : 0.0;
            hoverRing.material.alpha += (targetOpacity - hoverRing.material.alpha) * 0.15;
          }
        }
      });

      // ── Active Pour Animation handling ──
      if (activeAnim) {
        const anim = activeAnim;
        const sourceRoot = bottleRoots[anim.fromIdx];
        const sourcePivot = sourceRoot.getChildren()[0];
        const targetRoot = bottleRoots[anim.toIdx];

        const phaseSpeed: Record<string, number> = {
          lift: 3.0,
          move: 2.2,
          tilt: 2.5,
          pour: 1.6,
          untilt: 2.8,
          return: 2.5,
        };

        const speed = phaseSpeed[anim.phase] ?? 2.5;
        anim.progress += delta * speed;

        if (anim.progress >= 1) {
          anim.progress = 1;

          switch (anim.phase) {
            case 'lift':
              anim.phase = 'move';
              anim.progress = 0;
              break;
            case 'move':
              anim.phase = 'tilt';
              anim.progress = 0;
              break;
            case 'tilt':
              anim.phase = 'pour';
              anim.progress = 0;
              if (!stateRef.current.isMuted) playPourSound(0.5);

              // ── Create particles ──
              const targetLiquidH = stateRef.current.board[anim.toIdx].length * LAYER_HEIGHT;
              const targetMouthPos = basePositions[anim.toIdx].clone();
              targetMouthPos.y += targetLiquidH;

              const particleSystem = new ParticleSystem('particles', 80, scene);
              particleSystem.particleTexture = new Texture('/favicon.ico', scene); // standard texture fallback
              particleSystem.emitter = targetMouthPos;
              particleSystem.minEmitBox = new Vector3(-0.08, 0, -0.08);
              particleSystem.maxEmitBox = new Vector3(0.08, 0.05, 0.08);

              // Physics settings for particle system
              particleSystem.color1 = new Color4(getHexColor3(anim.color).r, getHexColor3(anim.color).g, getHexColor3(anim.color).b, 0.9);
              particleSystem.color2 = new Color4(getHexColor3(anim.color).r * 0.8, getHexColor3(anim.color).g * 0.8, getHexColor3(anim.color).b * 0.8, 0.5);
              particleSystem.colorDead = new Color4(0, 0, 0, 0.0);

              particleSystem.minSize = 0.05;
              particleSystem.maxSize = 0.08;
              particleSystem.minLifeTime = 0.3;
              particleSystem.maxLifeTime = 0.6;
              particleSystem.emitRate = 90;

              particleSystem.gravity = new Vector3(0, -9.81, 0);
              particleSystem.direction1 = new Vector3(-0.8, 1.5, -0.8);
              particleSystem.direction2 = new Vector3(0.8, 2.5, 0.8);

              particleSystem.minEmitPower = 0.6;
              particleSystem.maxEmitPower = 1.4;
              particleSystem.updateSpeed = 0.015;

              particleSystem.start();
              anim.particleSystem = particleSystem;
              break;

            case 'pour':
              anim.phase = 'untilt';
              anim.progress = 0;
              if (anim.streamMesh) {
                anim.streamMesh.dispose();
              }
              if (anim.particleSystem) {
                anim.particleSystem.stop();
                setTimeout(() => anim.particleSystem?.dispose(), 1000);
              }
              break;

            case 'untilt':
              anim.phase = 'return';
              anim.progress = 0;
              break;

            case 'return':
              const { nextBoard } = executePour(stateRef.current.board, anim.fromIdx, anim.toIdx);
              onMoveComplete(nextBoard, anim.fromIdx);
              
              // Reset the source bottle's spring state to match its landed base position
              if (bottleSprings[anim.fromIdx]) {
                bottleSprings[anim.fromIdx].y = basePositions[anim.fromIdx].y;
                bottleSprings[anim.fromIdx].vy = 0;
              }

              activeAnim = null;
              if (stateRef.current.selectedBottle === anim.fromIdx) {
                onBottleClick(-1);
              }
              setIsAnimating(false);
              // setupLayout() is omitted here so the React state update triggers it asynchronously,
              // preventing visual flashing of the liquid layers.
              break;
          }
        }

        // Apply physical movements during each phase
        if (activeAnim) {
          const progress = activeAnim.progress;
          const isLeft = activeAnim.startPos.x < activeAnim.targetPos.x;

          switch (activeAnim.phase) {
            case 'lift': {
              const startY = activeAnim.startPos.y;
              const liftH = activeAnim.liftedY - startY;
              sourceRoot.position.y = startY + liftH * easeOut(progress);
              break;
            }
            case 'move': {
              const t = easeInOut(progress);
              const sx = activeAnim.startPos.x;
              const sy = activeAnim.liftedY;
              const tx = activeAnim.targetPos.x;
              const ty = activeAnim.targetPos.y;

              const arcHeight = 0.5;
              const arcY = lerp(sy, ty, t) + arcHeight * Math.sin(t * Math.PI);
              sourceRoot.position.x = lerp(sx, tx, t);
              sourceRoot.position.y = arcY;
              sourceRoot.position.z = lerp(activeAnim.startPos.z, activeAnim.targetPos.z, t);
              break;
            }
            case 'tilt': {
              const tiltAngle = isLeft ? -1.65 : 1.65;
              sourcePivot.rotation.z = tiltAngle * easeOut(progress);
              break;
            }
            case 'pour': {
              const tiltAngle = isLeft ? -1.65 : 1.65;
              sourcePivot.rotation.z = tiltAngle;

              // Shrink source liquid (empties as a single block from top to bottom)
              const drainT = 1 - Math.pow(1 - progress, 2.2);
              const srcVisualNode = sourcePivot.getChildren()[0];
              const srcColorsCount = stateRef.current.board[activeAnim.fromIdx].length;

              if (srcVisualNode && srcColorsCount > 0) {
                // Find the color group cylinder containing the top layers.
                // We scan downwards from the top of the bottle to find the cylinder mesh representing the top color group.
                let groupStartIdx = -1;
                for (let k = srcColorsCount - 1; k >= 0; k--) {
                  const mesh = srcVisualNode.getChildren().find((c: any) => c.name === `layer_${k}`);
                  if (mesh) {
                    groupStartIdx = k;
                    break;
                  }
                }

                if (groupStartIdx !== -1) {
                  const mesh = srcVisualNode.getChildren().find((c: any) => c.name === `layer_${groupStartIdx}`) as any;
                  if (mesh) {
                    const origLayers = srcColorsCount - groupStartIdx;
                    const newHeight = (origLayers - activeAnim.pourAmount * drainT) * LAYER_HEIGHT;
                    const scale = newHeight / (origLayers * LAYER_HEIGHT);

                    mesh.scaling.y = Math.max(0, scale);
                    mesh.position.y = groupStartIdx * LAYER_HEIGHT + newHeight / 2;

                    if (groupStartIdx === 0) {
                      const cap = srcVisualNode.getChildren().find((c: any) => c.name === `layer_0_cap`);
                      if (cap) cap.scaling.y = mesh.scaling.y * 0.35;
                    }
                  }
                }
              }

              // Grow target liquid (fills as a single block from bottom to top)
              const fillT = Math.max(0, 1 - Math.pow(1 - Math.max(0, progress - 0.05), 2.0));
              const tgtVisualNode = targetRoot.getChildren()[0]?.getChildren()[0];
              const tgtColorsCount = stateRef.current.board[activeAnim.toIdx].length;

              if (tgtVisualNode) {
                let growCylinder = tgtVisualNode.getChildren().find((c: any) => c.name === `layer_${tgtColorsCount}`);

                if (!growCylinder) {
                  const color3 = getHexColor3(activeAnim.color);
                  const growMaterial = new PBRMaterial(`growFluidMat_${activeAnim.toIdx}_${tgtColorsCount}`, scene);
                  growMaterial.albedoColor = color3;
                  growMaterial.emissiveColor = Color3.Black();
                  growMaterial.roughness = 0.9;
                  growMaterial.metallic = 0.0;
                  growMaterial.alpha = 0.95;

                  const liquidRadius = TUBE_RADIUS * FLUID_SCALE;
                  growCylinder = MeshBuilder.CreateCylinder(`layer_${tgtColorsCount}`, {
                    height: activeAnim.pourAmount * LAYER_HEIGHT,
                    diameter: liquidRadius * 2,
                    tessellation: 32,
                  }, scene);
                  growCylinder.name = `layer_${tgtColorsCount}`;
                  growCylinder.position.y = tgtColorsCount * LAYER_HEIGHT + (activeAnim.pourAmount * LAYER_HEIGHT) / 2;
                  growCylinder.material = growMaterial;
                  growCylinder.parent = tgtVisualNode;

                  fluidMeshes.push(growCylinder);
                  violetGlow.excludedMeshes.push(growCylinder);
                  goldGlow.excludedMeshes.push(growCylinder);
                  glowLayer.addExcludedMesh(growCylinder);

                  if (tgtColorsCount === 0) {
                    const growCap = MeshBuilder.CreateSphere(`layerBottom_${activeAnim.toIdx}`, {
                      diameter: liquidRadius * 2,
                      slice: 0.5,
                      segments: 32,
                    }, scene);
                    growCap.name = `layer_0_cap`;
                    growCap.rotation.x = Math.PI;
                    growCap.scaling.y = fillT * 0.35;
                    growCap.material = growMaterial;
                    growCap.parent = tgtVisualNode;

                    fluidMeshes.push(growCap);
                    violetGlow.excludedMeshes.push(growCap);
                    goldGlow.excludedMeshes.push(growCap);
                    glowLayer.addExcludedMesh(growCap);
                  }
                }

                growCylinder.scaling.y = fillT;
                growCylinder.position.y = tgtColorsCount * LAYER_HEIGHT + (activeAnim.pourAmount * LAYER_HEIGHT * fillT) / 2;

                if (tgtColorsCount === 0) {
                  const growCap = tgtVisualNode.getChildren().find((c: any) => c.name === `layer_0_cap`);
                  if (growCap) growCap.scaling.y = fillT * 0.35;
                }
              }

              // ── 3. Draw volumetric curved flow stream ──
              if (activeAnim.streamMesh) {
                activeAnim.streamMesh.dispose();
              }

              const targetLiquidH = (tgtColorsCount + activeAnim.pourAmount * fillT) * LAYER_HEIGHT;

              // Calculate exact lip position of tilted bottle using pivot rotation
              const theta = sourcePivot.rotation.z;
              const neckRadius = TUBE_RADIUS * 0.75;
              const localLipX = theta < 0 ? neckRadius : -neckRadius;
              const lipOffsetX = localLipX * Math.cos(theta);
              const lipOffsetY = localLipX * Math.sin(theta);

              const startStreamPos = new Vector3(
                sourceRoot.position.x + lipOffsetX,
                sourceRoot.position.y + TUBE_BODY_HEIGHT + TUBE_NECK_HEIGHT + lipOffsetY,
                sourceRoot.position.z
              );
              const endStreamPos = basePositions[activeAnim.toIdx].clone();
              endStreamPos.y += targetLiquidH - 0.05;

              const midX = (startStreamPos.x + endStreamPos.x) / 2;
              const dropY = Math.min(startStreamPos.y, endStreamPos.y) - 0.1;

              const curve = Curve3.CreateQuadraticBezier(
                startStreamPos,
                new Vector3(midX, dropY, 0),
                endStreamPos,
                20
              );

              const streamRadius = 0.035 + 0.015 * (1 - progress);
              activeAnim.streamMesh = MeshBuilder.CreateTube('stream', {
                path: curve.getPoints(),
                radius: streamRadius,
                tessellation: 8,
                updatable: true,
              }, scene);

              const streamMat = new PBRMaterial('streamMat', scene);
              const colorVal = getHexColor3(activeAnim.color);
              streamMat.albedoColor = colorVal;
              streamMat.emissiveColor = Color3.Black();
              streamMat.roughness = 0.9;
              streamMat.metallic = 0.0;
              streamMat.alpha = 0.92;
              activeAnim.streamMesh.material = streamMat;
              violetGlow.excludedMeshes.push(activeAnim.streamMesh);
              goldGlow.excludedMeshes.push(activeAnim.streamMesh);
              glowLayer.addExcludedMesh(activeAnim.streamMesh);
              break;
            }
            case 'untilt': {
              const tiltAngleBack = isLeft ? -1.65 : 1.65;
              sourcePivot.rotation.z = tiltAngleBack * (1 - easeInOut(progress));
              break;
            }
            case 'return': {
              const t = easeInOut(progress);
              const arcReturn = 0.2 * Math.sin(t * Math.PI);
              sourceRoot.position.x = lerp(activeAnim.targetPos.x, activeAnim.startPos.x, t);
              sourceRoot.position.y = lerp(activeAnim.targetPos.y, activeAnim.startPos.y, t) + arcReturn;
              sourceRoot.position.z = lerp(activeAnim.targetPos.z, activeAnim.startPos.z, t);
              break;
            }
          }
        }
      }
    });

    engine.runRenderLoop(() => {
      scene.render();
    });

    // Cleanup resources
    return () => {
      window.removeEventListener('resize', setupLayout);
      pointerObserver.remove();
      scene.dispose();
      engine.dispose();
    };
  }, []);

  return (
    <div className="w-full h-full relative overflow-hidden flex items-center justify-center select-none touch-manipulation">
      <canvas
        ref={containerRef}
        className="w-full h-full block bg-transparent"
        style={{ outline: 'none', touchAction: 'none' }}
      />
    </div>
  );
}

// ── Math Helpers ──
function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}
function easeOut(t: number) {
  return 1 - Math.pow(1 - t, 3);
}
function easeInOut(t: number) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}
