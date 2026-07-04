'use client';

import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { BoardState, isValidPour, executePour } from '../utils/gameLogic';
import { playClickSound, playPourSound } from '../utils/sound';

interface ThreeGameProps {
  board: BoardState;
  selectedBottle: number | null;
  onBottleClick: (idx: number) => void;
  isAnimating: boolean;
  setIsAnimating: (animating: boolean) => void;
  onMoveComplete: (nextBoard: BoardState) => void;
  isMuted: boolean;
}

// ── 3D Design Constants ──
const TUBE_RADIUS = 0.44;
const TUBE_BODY_HEIGHT = 1.8;
const TUBE_NECK_HEIGHT = 0.25;
const LAYER_HEIGHT = 0.45;
const FLUID_SCALE = 0.95; // Slightly smaller to avoid Z-fighting inside glass

// Hex parser helper
function getHexColor(hex: string): number {
  return parseInt(hex.replace('#', '0x'), 16);
}

export default function ThreeGame({
  board,
  selectedBottle,
  onBottleClick,
  isAnimating,
  setIsAnimating,
  onMoveComplete,
  isMuted,
}: ThreeGameProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const setupLayoutRef = useRef<() => void>(() => {});

  // Keep references to sync React updates with Three.js loops
  const stateRef = useRef({ board, selectedBottle, isAnimating, isMuted });
  useEffect(() => {
    stateRef.current = { board, selectedBottle, isAnimating, isMuted };
  }, [board, selectedBottle, isAnimating, isMuted]);

  // Re-run setupLayout whenever board/selectedBottle updates in React
  useEffect(() => {
    if (setupLayoutRef.current) {
      setupLayoutRef.current();
    }
  }, [board, selectedBottle, isMuted]);

  useEffect(() => {
    if (!containerRef.current) return;

    const containerDiv = containerRef.current;
    let width = containerDiv.clientWidth || 500;
    let height = containerDiv.clientHeight || 450;

    // ── 1. Create Renderer, Scene, Camera ──
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 100);
    camera.position.set(0, 0.3, 9.0);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    containerDiv.appendChild(renderer.domElement);

    // ── 2. Setup Lighting ──
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.7);
    scene.add(ambientLight);

    // Key light
    const dirLight = new THREE.DirectionalLight(0xffffff, 1.2);
    dirLight.position.set(3, 7, 5);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.width = 1024;
    dirLight.shadow.mapSize.height = 1024;
    dirLight.shadow.bias = -0.001;
    scene.add(dirLight);

    // Rim light from behind (gives gorgeous shiny edges to glass)
    const rimLight = new THREE.DirectionalLight(0xffffff, 2.0);
    rimLight.position.set(-3, 3, -4);
    scene.add(rimLight);

    // Back magical violet glow
    const backGlow = new THREE.PointLight(0x8b5cf6, 4.0, 14);
    backGlow.position.set(0, 1.5, -2.5);
    scene.add(backGlow);

    // Back warm gold glow
    const goldLight = new THREE.PointLight(0xf59e0b, 3.0, 10);
    goldLight.position.set(0, -2.0, -1.5);

    // Front fill light to eliminate dark faces
    const frontFill = new THREE.PointLight(0xffffff, 1.5, 12);
    frontFill.position.set(0, 1.0, 4.0);
    scene.add(frontFill);
    scene.add(goldLight);

    // ── 3. Geometries & Materials ──
    // Custom test tube glass material (Physical PBR for realistic transmission)
    const glassMaterial = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.18,
      roughness: 0.05,
      metalness: 0.05,
      transmission: 0.96,
      ior: 1.45,
      thickness: 0.05,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    const glassBodyGeo = new THREE.CylinderGeometry(TUBE_RADIUS, TUBE_RADIUS, TUBE_BODY_HEIGHT, 32, 1, true);
    const glassBottomGeo = new THREE.SphereGeometry(
      TUBE_RADIUS,
      32,
      16,
      0,
      Math.PI * 2,
      Math.PI * 0.5,
      Math.PI * 0.5
    );
    const glassNeckGeo = new THREE.CylinderGeometry(
      TUBE_RADIUS * 0.75,
      TUBE_RADIUS,
      TUBE_NECK_HEIGHT,
      32,
      1,
      true
    );
    const glassLipGeo = new THREE.TorusGeometry(TUBE_RADIUS * 0.75, 0.02, 8, 32);

    // Liquid geometries
    const fluidRadius = TUBE_RADIUS * FLUID_SCALE;
    const fluidBodyGeo = new THREE.CylinderGeometry(fluidRadius, fluidRadius, LAYER_HEIGHT, 32, 1);
    const fluidBottomGeo = new THREE.SphereGeometry(
      fluidRadius,
      32,
      16,
      0,
      Math.PI * 2,
      Math.PI * 0.5,
      Math.PI * 0.5
    );

    // Shared groups
    const bottlesGroup = new THREE.Group();
    scene.add(bottlesGroup);

    // Raycaster for inputs
    const raycaster = new THREE.Raycaster();
    const mouse = new THREE.Vector2();

    // Track active tube meshes for hit detection
    let clickableMeshes: THREE.Object3D[] = [];
    let bottleObjects: THREE.Group[] = [];
    let basePositions: THREE.Vector3[] = [];

    // Per-bottle spring state for smooth selection lift + tap feedback
    const bottleSprings: { y: number; vy: number; scale: number; scaleV: number }[] = [];
    // Hover glow tracking
    let hoveredBottle = -1;
    const glowMeshes: (THREE.Mesh | null)[] = [];

    // Track animations
    let activeAnim: {
      fromIdx: number;
      toIdx: number;
      phase: 'lift' | 'move' | 'tilt' | 'pour' | 'untilt' | 'return';
      progress: number;
      pourAmount: number;
      color: string;
      startPos: THREE.Vector3;
      targetPos: THREE.Vector3;
      liftedY: number;
      streamMesh?: THREE.Mesh;
      particles?: THREE.Points;
      particleVelocity?: THREE.Vector3[];
      particleLife?: number[];
    } | null = null;

    // Redraw the 3D layout completely
    function setupLayout() {
      setupLayoutRef.current = setupLayout;
      // Clear previous
      while (bottlesGroup.children.length > 0) {
        bottlesGroup.remove(bottlesGroup.children[0]);
      }
      clickableMeshes = [];
      bottleObjects = [];
      basePositions = [];

      const currentBoard = stateRef.current.board;
      const count = currentBoard.length;
      if (count === 0) return;

      const rows = count > 5 ? 2 : 1;
      const cols = rows === 2 ? Math.ceil(count / 2) : count;

      // Adjust camera distance dynamically for different screen sizes
      const aspect = width / height;
      camera.aspect = aspect;
      camera.fov = aspect < 1 ? 65 : 50; // wider field of view on portrait screens
      camera.updateProjectionMatrix();

      // Horizontal spacing
      const xSpacing = aspect < 1 ? 1.4 : 1.65;
      const xStart = -((cols - 1) * xSpacing) / 2;

      for (let i = 0; i < count; i++) {
        const row = rows === 2 && i >= cols ? 1 : 0;
        const col = rows === 2 && i >= cols ? i - cols : i;
        const colsInRow = row === 1 ? count - cols : cols;
        const rowXStart = -((colsInRow - 1) * xSpacing) / 2;

        const posX = rowXStart + col * xSpacing;
        const posY = rows === 1 ? -0.5 : 1.2 - row * 3.0;
        const posZ = 0;

        const basePos = new THREE.Vector3(posX, posY, posZ);
        basePositions.push(basePos);

        // Build Bottle Group
        const bottleGroup = new THREE.Group();
        bottleGroup.position.copy(basePos);
        // Pivot point at the mouth center
        const pivot = new THREE.Group();
        pivot.position.set(0, TUBE_BODY_HEIGHT + TUBE_NECK_HEIGHT, 0);
        bottleGroup.add(pivot);

        // Offset the mesh group downwards so rotation is centered at mouth pivot
        const meshGroup = new THREE.Group();
        meshGroup.position.set(0, -(TUBE_BODY_HEIGHT + TUBE_NECK_HEIGHT), 0);
        pivot.add(meshGroup);

        // ── A. Build Glass Tube ──
        const bodyMesh = new THREE.Mesh(glassBodyGeo, glassMaterial);
        bodyMesh.position.set(0, TUBE_BODY_HEIGHT / 2, 0);
        meshGroup.add(bodyMesh);

        const bottomMesh = new THREE.Mesh(glassBottomGeo, glassMaterial);
        bottomMesh.position.set(0, 0, 0);
        bottomMesh.rotation.x = Math.PI;
        meshGroup.add(bottomMesh);

        const neckMesh = new THREE.Mesh(glassNeckGeo, glassMaterial);
        neckMesh.position.set(0, TUBE_BODY_HEIGHT + TUBE_NECK_HEIGHT / 2, 0);
        meshGroup.add(neckMesh);

        const lipMesh = new THREE.Mesh(glassLipGeo, glassMaterial);
        lipMesh.position.set(0, TUBE_BODY_HEIGHT + TUBE_NECK_HEIGHT, 0);
        lipMesh.rotation.x = Math.PI / 2;
        meshGroup.add(lipMesh);

        // ── B. Fill Liquids ──
        const colors = currentBoard[i];
        const liquidGroup = new THREE.Group();
        meshGroup.add(liquidGroup);

        colors.forEach((colorHex, idx) => {
          const fluidColor = getHexColor(colorHex);
          const fluidMaterial = new THREE.MeshPhysicalMaterial({
            color: fluidColor,
            emissive: fluidColor,
            emissiveIntensity: 0.15,
            roughness: 0.15,
            metalness: 0.05,
            transparent: true,
            opacity: 0.95,
            transmission: 0.05,
            clearcoat: 1.0,
            clearcoatRoughness: 0.08,
          });

          // Main layer cylinder
          const cyMesh = new THREE.Mesh(fluidBodyGeo, fluidMaterial);
          cyMesh.position.set(0, idx * LAYER_HEIGHT + LAYER_HEIGHT / 2, 0);
          cyMesh.name = `layer_${idx}`;
          liquidGroup.add(cyMesh);

          // Rounded cap for bottommost layer
          if (idx === 0) {
            const capMesh = new THREE.Mesh(fluidBottomGeo, fluidMaterial);
            capMesh.position.set(0, 0, 0);
            capMesh.rotation.x = Math.PI;
            capMesh.name = `layer_0_cap`;
            liquidGroup.add(capMesh);
          }
        });

        // ── C. Selection Lift ──
        // Init spring state for each bottle
        bottleSprings[i] = { y: basePos.y, vy: 0, scale: 1, scaleV: 0 };

        // ── E. Hover Glow Ring ──
        const glowRingGeo = new THREE.RingGeometry(TUBE_RADIUS * 1.1, TUBE_RADIUS * 1.5, 32);
        const glowRingMat = new THREE.MeshBasicMaterial({
          color: 0x8b5cf6,
          transparent: true,
          opacity: 0,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const glowRing = new THREE.Mesh(glowRingGeo, glowRingMat);
        glowRing.rotation.x = -Math.PI / 2;
        glowRing.position.set(0, -0.02, 0);
        meshGroup.add(glowRing);
        glowMeshes[i] = glowRing;

        if (stateRef.current.selectedBottle === i) {
          bottleGroup.position.y += 0.35;
        }

        // ── D. Invisible Generous Tap Target Hit Mesh ──
        const hitGeo = new THREE.CylinderGeometry(
          TUBE_RADIUS * 1.55,
          TUBE_RADIUS * 1.55,
          TUBE_BODY_HEIGHT + TUBE_NECK_HEIGHT + 0.15,
          16
        );
        const hitMat = new THREE.MeshBasicMaterial({
          transparent: true,
          opacity: 0,
          depthWrite: false
        });
        const hitMesh = new THREE.Mesh(hitGeo, hitMat);
        // Center vertically over the tube
        hitMesh.position.set(0, (TUBE_BODY_HEIGHT + TUBE_NECK_HEIGHT) / 2, 0);
        meshGroup.add(hitMesh);

        bottlesGroup.add(bottleGroup);
        bottleObjects.push(bottleGroup);

        // Add hitMesh to clickable list for Raycasting
        hitMesh.userData = { bottleIndex: i };
        clickableMeshes.push(hitMesh);
      }
    }

    setupLayout();

    // ── 4. Pour Animation Implementation ──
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
      const targetPivotX = tgtPos.x + (isLeft ? -0.7 : 0.7);
      const targetPivotY = tgtPos.y + totalTubeH * 0.6;
      const targetPivotZ = 0.05;

      activeAnim = {
        fromIdx,
        toIdx,
        phase: 'lift',
        progress: 0,
        pourAmount,
        color: colorHex,
        startPos: srcPos,
        targetPos: new THREE.Vector3(targetPivotX, targetPivotY, targetPivotZ),
        liftedY: srcPos.y + 0.9,
      };
    }

    // ── 5. Pointer Interaction / Input Handling ──
    function raycastBottle(clientX: number, clientY: number): number {
      const rect = renderer.domElement.getBoundingClientRect();
      mouse.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      mouse.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(mouse, camera);
      const intersects = raycaster.intersectObjects(clickableMeshes);
      if (intersects.length > 0) return intersects[0].object.userData.bottleIndex;
      return -1;
    }

    // Hover / pointer move for glow feedback
    const onPointerMove = (e: PointerEvent) => {
      if (stateRef.current.isAnimating || activeAnim) {
        hoveredBottle = -1;
        return;
      }
      hoveredBottle = raycastBottle(e.clientX, e.clientY);
    };
    renderer.domElement.addEventListener('pointermove', onPointerMove);

    const handlePointerDown = (clientX: number, clientY: number) => {
      if (stateRef.current.isAnimating || activeAnim) return;

      const idx = raycastBottle(clientX, clientY);
      if (idx < 0) return;

      // Tap feedback — punch the spring scale
      if (bottleSprings[idx]) bottleSprings[idx].scaleV = -2.0;

      const fromIdx = stateRef.current.selectedBottle;
      if (fromIdx === null) {
        if (stateRef.current.board[idx].length > 0) {
          if (!stateRef.current.isMuted) playClickSound();
          onBottleClick(idx);
        }
      } else if (fromIdx === idx) {
        if (!stateRef.current.isMuted) playClickSound();
        onBottleClick(-1);
      } else if (isValidPour(stateRef.current.board, fromIdx, idx)) {
        if (!stateRef.current.isMuted) playClickSound();
        runPourAnimation(fromIdx, idx);
      } else {
        if (!stateRef.current.isMuted) playClickSound();
        if (stateRef.current.board[idx].length > 0) {
          onBottleClick(idx);
        } else {
          onBottleClick(-1);
        }
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      handlePointerDown(e.clientX, e.clientY);
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);

    // ── 6. Render & Tick loop ──
    let lastTime = performance.now();
    let elapsed = 0;
    let animationFrameId: number;

    const tick = () => {
      const now = performance.now();
      const delta = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;
      elapsed += delta;

      // ── Spring-damped selection lift, hover glow, tap scale feedback ──
      bottleObjects.forEach((bottle, i) => {
        const spring = bottleSprings[i];
        if (!spring) return;

        // Skip bottles being animated by pour
        if (activeAnim && activeAnim.fromIdx === i) return;

        // Target Y: lifted if selected, base otherwise
        const isSelected = stateRef.current.selectedBottle === i;
        const targetY = isSelected
          ? basePositions[i].y + 0.4 + Math.sin(elapsed * 3.5) * 0.04
          : basePositions[i].y;

        // Spring physics for Y position (stiffness=120, damping=12)
        const stiffness = 120;
        const damping = 12;
        const forceY = stiffness * (targetY - spring.y) - damping * spring.vy;
        spring.vy += forceY * delta;
        spring.y += spring.vy * delta;
        bottle.position.y = spring.y;

        // Spring physics for scale (tap punch feedback)
        const targetScale = 1.0;
        const scaleForce = 200 * (targetScale - spring.scale) - 15 * spring.scaleV;
        spring.scaleV += scaleForce * delta;
        spring.scale += spring.scaleV * delta;
        bottle.scale.setScalar(spring.scale);

        // Hover glow ring
        const glow = glowMeshes[i];
        if (glow) {
          const mat = glow.material as THREE.MeshBasicMaterial;
          const targetOpacity = (hoveredBottle === i || isSelected) ? 0.35 : 0;
          mat.opacity += (targetOpacity - mat.opacity) * 0.15;
        }
      });

      // ── Process Active Pour Animation Phases ──
      if (activeAnim) {
        const anim = activeAnim;
        const sourceGroup = bottleObjects[anim.fromIdx];
        const sourcePivot = sourceGroup.children[0] as THREE.Group; // pivot group
        const targetGroup = bottleObjects[anim.toIdx];

        // Physics-tuned speeds: slower for dramatic phases, snappier for transitions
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

              // ── Create pour splash particles with physics ──
              const pCount = 30;
              const pGeo = new THREE.BufferGeometry();
              const pPositions = new Float32Array(pCount * 3);
              const pVelocity: THREE.Vector3[] = [];
              const pLife: number[] = [];
              const targetLiquidH = stateRef.current.board[anim.toIdx].length * LAYER_HEIGHT;
              const targetMouthPos = basePositions[anim.toIdx].clone();
              targetMouthPos.y += targetLiquidH;

              for (let j = 0; j < pCount; j++) {
                pPositions[j * 3] = targetMouthPos.x + (Math.random() - 0.5) * 0.15;
                pPositions[j * 3 + 1] = targetMouthPos.y;
                pPositions[j * 3 + 2] = targetMouthPos.z + (Math.random() - 0.5) * 0.15;

                // Smaller, more realistic splash velocities
                pVelocity.push(
                  new THREE.Vector3(
                    (Math.random() - 0.5) * 0.8,
                    Math.random() * 1.2 + 0.3,
                    (Math.random() - 0.5) * 0.8
                  )
                );
                pLife.push(1.0); // full life
              }

              pGeo.setAttribute('position', new THREE.BufferAttribute(pPositions, 3));
              const pMat = new THREE.PointsMaterial({
                color: getHexColor(anim.color),
                size: 0.06,
                transparent: true,
                opacity: 0.9,
              });

              anim.particles = new THREE.Points(pGeo, pMat);
              anim.particleVelocity = pVelocity;
              anim.particleLife = pLife;
              scene.add(anim.particles);
              break;

            case 'pour':
              anim.phase = 'untilt';
              anim.progress = 0;

              // Clean up pour elements
              if (anim.streamMesh) {
                scene.remove(anim.streamMesh);
                anim.streamMesh.geometry.dispose();
                (anim.streamMesh.material as THREE.Material).dispose();
              }
              if (anim.particles) {
                scene.remove(anim.particles);
                anim.particles.geometry.dispose();
                (anim.particles.material as THREE.Material).dispose();
              }
              break;

            case 'untilt':
              anim.phase = 'return';
              anim.progress = 0;
              break;

            case 'return':
              // Sync state to React
              const { nextBoard } = executePour(stateRef.current.board, anim.fromIdx, anim.toIdx);
              onMoveComplete(nextBoard);

              activeAnim = null;
              onBottleClick(-1);
              setIsAnimating(false);
              setupLayout();
              break;
          }
        }

        // Apply visual updates per phase
        if (activeAnim) {
          const progress = activeAnim.progress;
          switch (activeAnim.phase) {
            case 'lift': {
              const startY = activeAnim.startPos.y;
              const liftH = activeAnim.liftedY - startY;
              sourceGroup.position.y = startY + liftH * easeOut(progress);
              break;
            }
            case 'move': {
              const t = easeInOut(progress);
              const sx = activeAnim.startPos.x;
              const sy = activeAnim.liftedY;
              const tx = activeAnim.targetPos.x;
              const ty = activeAnim.targetPos.y;
              // Parabolic arc: rise at midpoint for natural gravity-like trajectory
              const arcHeight = 0.5;
              const arcY = lerp(sy, ty, t) + arcHeight * Math.sin(t * Math.PI);
              sourceGroup.position.x = lerp(sx, tx, t);
              sourceGroup.position.y = arcY;
              sourceGroup.position.z = lerp(activeAnim.startPos.z, activeAnim.targetPos.z, t);
              break;
            }
            case 'tilt': {
              // Move pivot to mouth lip, swing body
              const isLeft = activeAnim.startPos.x < activeAnim.targetPos.x;
              const tiltAngle = isLeft ? -1.65 : 1.65; // ~95 degrees for a natural pour
              sourcePivot.rotation.z = tiltAngle * easeOut(progress);
              break;
            }
            case 'pour': {
              const isLeft = activeAnim.startPos.x < activeAnim.targetPos.x;
              const tiltAngle = isLeft ? -1.65 : 1.65;
              sourcePivot.rotation.z = tiltAngle;

              // Gravity-accelerated drain: starts slow, accelerates
              const drainT = 1 - Math.pow(1 - progress, 2.2);

              // ── 1. Shrink source liquid ──
              const srcLiquidGroup = sourcePivot.children[0].children[4] as THREE.Group;
              const srcColorsCount = stateRef.current.board[activeAnim.fromIdx].length;
              if (srcLiquidGroup && srcColorsCount > 0) {
                const startIdx = srcColorsCount - activeAnim.pourAmount;
                for (let k = startIdx; k < srcColorsCount; k++) {
                  const mesh = srcLiquidGroup.getObjectByName(`layer_${k}`) as THREE.Mesh;
                  if (mesh) {
                    mesh.scale.y = 1 - drainT;
                    mesh.position.y = k * LAYER_HEIGHT + (LAYER_HEIGHT / 2) * (1 - drainT);
                  }
                  if (k === 0) {
                    const cap = srcLiquidGroup.getObjectByName(`layer_0_cap`) as THREE.Mesh;
                    if (cap) cap.scale.y = 1 - drainT;
                  }
                }
              }

              // ── 2. Grow target liquid ──
              const tgtPivot = targetGroup.children[0] as THREE.Group;
              const tgtMeshGroup = tgtPivot.children[0] as THREE.Group;
              const tgtLiquidGroup = tgtMeshGroup.children[4] as THREE.Group;
              const tgtColorsCount = stateRef.current.board[activeAnim.toIdx].length;

              // Fill follows drain with slight delay (liquid travel time)
              const fillT = Math.max(0, 1 - Math.pow(1 - Math.max(0, progress - 0.05), 2.0));

              if (tgtLiquidGroup) {
                for (let k = 0; k < activeAnim.pourAmount; k++) {
                  const layerIdx = tgtColorsCount + k;
                  let growCylinder = tgtLiquidGroup.getObjectByName(`layer_${layerIdx}`) as THREE.Mesh;

                  if (!growCylinder) {
                    const growMaterial = new THREE.MeshPhysicalMaterial({
                      color: getHexColor(activeAnim.color),
                      emissive: getHexColor(activeAnim.color),
                      emissiveIntensity: 0.15,
                      roughness: 0.15,
                      metalness: 0.05,
                      transparent: true,
                      opacity: 0.95,
                      transmission: 0.05,
                      clearcoat: 1.0,
                      clearcoatRoughness: 0.08,
                    });

                    growCylinder = new THREE.Mesh(fluidBodyGeo, growMaterial);
                    growCylinder.name = `layer_${layerIdx}`;
                    growCylinder.position.set(0, layerIdx * LAYER_HEIGHT + LAYER_HEIGHT / 2, 0);
                    growCylinder.scale.y = 0.001;
                    tgtLiquidGroup.add(growCylinder);

                    if (layerIdx === 0) {
                      const growCap = new THREE.Mesh(fluidBottomGeo, growMaterial);
                      growCap.name = `layer_0_cap`;
                      growCap.position.set(0, 0, 0);
                      growCap.rotation.x = Math.PI;
                      growCap.scale.y = 0.001;
                      tgtLiquidGroup.add(growCap);
                    }
                  }

                  growCylinder.scale.y = fillT;
                  growCylinder.position.y = layerIdx * LAYER_HEIGHT + (LAYER_HEIGHT / 2) * fillT;

                  if (layerIdx === 0) {
                    const growCap = tgtLiquidGroup.getObjectByName(`layer_0_cap`) as THREE.Mesh;
                    if (growCap) growCap.scale.y = fillT;
                  }
                }
              }

              // ── 3. Draw volumetric flow stream curve ──
              if (activeAnim.streamMesh) {
                scene.remove(activeAnim.streamMesh);
                activeAnim.streamMesh.geometry.dispose();
                (activeAnim.streamMesh.material as THREE.Material).dispose();
              }

              const targetLiquidH = (tgtColorsCount + activeAnim.pourAmount * fillT) * LAYER_HEIGHT;
              // Stream origin: exactly at the lip of the tilted pouring bottle mouth
              const startStreamPos = new THREE.Vector3(
                activeAnim.targetPos.x + (isLeft ? 0.4 : -0.4),
                activeAnim.targetPos.y + TUBE_BODY_HEIGHT + TUBE_NECK_HEIGHT - 0.1,
                activeAnim.targetPos.z
              );
              const endStreamPos = basePositions[activeAnim.toIdx].clone();
              endStreamPos.y += targetLiquidH - 0.05;

              // Gravity-curved stream: control point drops below midpoint for a falling arc
              const midX = (startStreamPos.x + endStreamPos.x) / 2;
              const dropY = Math.min(startStreamPos.y, endStreamPos.y) - 0.1;
              const curve = new THREE.QuadraticBezierCurve3(
                startStreamPos,
                new THREE.Vector3(midX, dropY, 0),
                endStreamPos
              );

              // Stream thickness tapers as pour nears completion
              const streamRadius = 0.035 + 0.015 * (1 - progress);
              const streamGeo = new THREE.TubeGeometry(curve, 20, streamRadius, 8, false);
              const streamMat = new THREE.MeshPhysicalMaterial({
                color: getHexColor(activeAnim.color),
                emissive: getHexColor(activeAnim.color),
                emissiveIntensity: 0.2,
                roughness: 0.1,
                transparent: true,
                opacity: 0.92,
                transmission: 0.05,
              });
              activeAnim.streamMesh = new THREE.Mesh(streamGeo, streamMat);
              scene.add(activeAnim.streamMesh);

              // ── 4. Physics-driven splash particles ──
              if (activeAnim.particles && activeAnim.particleVelocity && activeAnim.particleLife) {
                const positions = activeAnim.particles.geometry.attributes.position.array as Float32Array;
                const v = activeAnim.particleVelocity;
                const life = activeAnim.particleLife;
                const gravity = 6.0;
                const drag = 0.97;

                for (let j = 0; j < v.length; j++) {
                  // Apply velocity with drag
                  v[j].x *= drag;
                  v[j].z *= drag;
                  v[j].y -= gravity * delta;

                  positions[j * 3] += v[j].x * delta;
                  positions[j * 3 + 1] += v[j].y * delta;
                  positions[j * 3 + 2] += v[j].z * delta;

                  // Fade lifetime
                  life[j] -= delta * 1.5;

                  // Re-emit at splash point when particle dies or falls below surface
                  if (life[j] <= 0 || positions[j * 3 + 1] < endStreamPos.y - 0.1) {
                    positions[j * 3] = endStreamPos.x + (Math.random() - 0.5) * 0.15;
                    positions[j * 3 + 1] = endStreamPos.y;
                    positions[j * 3 + 2] = endStreamPos.z + (Math.random() - 0.5) * 0.15;
                    v[j].set(
                      (Math.random() - 0.5) * 0.6,
                      Math.random() * 0.8 + 0.2,
                      (Math.random() - 0.5) * 0.6
                    );
                    life[j] = 0.5 + Math.random() * 0.5;
                  }
                }
                // Fade particle opacity as pour finishes
                (activeAnim.particles.material as THREE.PointsMaterial).opacity = 0.9 * (1 - progress * 0.5);
                activeAnim.particles.geometry.attributes.position.needsUpdate = true;
              }
              break;
            }
            case 'untilt': {
              const isLeft = activeAnim.startPos.x < activeAnim.targetPos.x;
              const tiltAngleBack = isLeft ? -1.65 : 1.65;
              sourcePivot.rotation.z = tiltAngleBack * (1 - easeInOut(progress));
              break;
            }
            case 'return': {
              const t = easeInOut(progress);
              // Gentle downward arc on return
              const arcReturn = 0.2 * Math.sin(t * Math.PI);
              sourceGroup.position.x = lerp(activeAnim.targetPos.x, activeAnim.startPos.x, t);
              sourceGroup.position.y = lerp(activeAnim.targetPos.y, activeAnim.startPos.y, t) + arcReturn;
              sourceGroup.position.z = lerp(activeAnim.targetPos.z, activeAnim.startPos.z, t);
              break;
            }
          }
        }
      }

      renderer.render(scene, camera);
      animationFrameId = requestAnimationFrame(tick);
    };

    tick();

    // ── 7. Resize Observer for dynamic dimensions ──
    const resizeObserver = new ResizeObserver((entries) => {
      for (let entry of entries) {
        width = entry.contentRect.width;
        height = entry.contentRect.height;
        renderer.setSize(width, height);
        setupLayout();
      }
    });
    resizeObserver.observe(containerDiv);

    return () => {
      cancelAnimationFrame(animationFrameId);
      resizeObserver.disconnect();

      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      containerDiv.removeChild(renderer.domElement);

      // Dispose resources
      glassBodyGeo.dispose();
      glassBottomGeo.dispose();
      glassNeckGeo.dispose();
      glassLipGeo.dispose();
      fluidBodyGeo.dispose();
      fluidBottomGeo.dispose();
      glassMaterial.dispose();
      backGlow.dispose();
      renderer.dispose();
    };
  }, []);

  return (
    <div className="w-full h-full relative overflow-hidden flex items-center justify-center select-none touch-manipulation">
      <div
        ref={containerRef}
        className="w-full h-full block bg-transparent"
        style={{ touchAction: 'none' }}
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
