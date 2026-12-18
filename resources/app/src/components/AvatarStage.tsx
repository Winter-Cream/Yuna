import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRM } from '@pixiv/three-vrm';
import { AvatarMode, YunaState } from '../types';

type CompanionAction = 'dance' | 'approach' | null;

interface AvatarStageProps {
  state: YunaState;
  mode: AvatarMode;
  vrmUrl: string | null;
  audioLevel?: number;
  speechText?: string;
  companionAction?: CompanionAction;
  customVideos: {
    idle?: string;
    thinking?: string;
    speaking?: string;
  };
}

const PARTICLES = Array.from({ length: 22 }, (_, i) => ({
  id: i,
  left: `${(i * 37) % 100}%`,
  top: `${(i * 53) % 100}%`,
  size: (i % 3) + 1.5,
  dur: `${10 + (i % 7) * 2}s`,
  delay: `${-(i % 5) * 2.2}s`,
}));

export const AvatarStage: React.FC<AvatarStageProps> = ({
  state,
  mode,
  vrmUrl,
  audioLevel = 0,
  speechText = '',
  companionAction = null,
  customVideos,
}) => {
  const [parallax, setParallax] = useState({ rx: 0, ry: 0, tx: 0, ty: 0 });
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef<YunaState>(state);
  const audioLevelRef = useRef<number>(audioLevel);
  const speechTextRef = useRef<string>(speechText);
  const companionActionRef = useRef<CompanionAction>(companionAction);
  const actionStartedAtRef = useRef(0);
  const pointerRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  stateRef.current = state;
  audioLevelRef.current = audioLevel;
  speechTextRef.current = speechText;
  if (companionActionRef.current !== companionAction) {
    companionActionRef.current = companionAction;
    actionStartedAtRef.current = performance.now();
  }

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const nx = (e.clientX / window.innerWidth - 0.5) * 2;
      const ny = (e.clientY / window.innerHeight - 0.5) * 2;
      pointerRef.current = { x: nx, y: ny };
      setParallax({
        ry: nx * 1.4,
        rx: -ny * 1.0,
        tx: nx * 6,
        ty: ny * 4,
      });
    };
    window.addEventListener('mousemove', onMove, { passive: true });
    return () => window.removeEventListener('mousemove', onMove);
  }, []);

  useEffect(() => {
    if (mode !== 'vrm' || !vrmUrl || !canvasHostRef.current) return;

    const host = canvasHostRef.current;
    const width = host.clientWidth || window.innerWidth;
    const height = host.clientHeight || window.innerHeight;

    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.innerHTML = '';
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(28, width / height, 0.1, 20);
    const frameCamera = (w: number, h: number) => {
      const aspect = w / h;
      // Leave enough headroom for the full avatar in tall, narrow companion windows.
      const distance = THREE.MathUtils.clamp(5.05 + (1 - aspect) * 1.15, 5.05, 5.85);
      camera.aspect = aspect;
      camera.position.set(0, 1.15, distance);
      camera.lookAt(0, 0.83, 0);
      camera.updateProjectionMatrix();
    };
    frameCamera(width, height);

    const ambient = new THREE.AmbientLight(0xf5f2eb, 1.15);
    scene.add(ambient);

    const keyLight = new THREE.DirectionalLight(0xfff4dc, 1.45);
    keyLight.position.set(1.2, 2.2, 2.0);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xd4af37, 0.75);
    rimLight.position.set(-1.5, 1.6, -1.5);
    scene.add(rimLight);

    const lookAtTarget = new THREE.Object3D();
    lookAtTarget.position.set(0, 1.4, 2);
    scene.add(lookAtTarget);

    let vrm: VRM | null = null;
    let disposed = false;
    let baseAvatarZ = 0;
    let baseHipsY = 0;
    let approachOffset = 0;

    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));
    loader.load(
      vrmUrl,
      (gltf) => {
        if (disposed) return;
        const loaded = gltf.userData.vrm as VRM | undefined;
        if (!loaded) return;
        vrm = loaded;
        baseAvatarZ = loaded.scene.position.z;
        const hips = loaded.humanoid?.getNormalizedBoneNode('hips');
        if (hips) baseHipsY = hips.position.y;
        if (vrm.lookAt) {
          vrm.lookAt.target = lookAtTarget;
        }
        // The model contains authored hair spring chains. Give strands that
        // were imported with gravity disabled a very light downward pull so
        // they respond visibly to Yuna's head movement without drooping.
        vrm.springBoneManager?.joints.forEach((joint) => {
          if (!joint.bone.name.toLowerCase().includes('hair')) return;
          if (joint.settings.gravityPower === 0) joint.settings.gravityPower = 0.025;
          joint.settings.dragForce = Math.min(joint.settings.dragForce, 0.35);
        });
        scene.add(vrm.scene);
      },
      undefined,
      (err) => {
        console.error('Failed to load VRM:', err);
      }
    );

    const clock = new THREE.Clock();
    let rafId = 0;
    let smoothEnergy = 0;
    let lastSpeechAt = 0;
    let lastSpeechTextSeen = '';
    const expressionWeights: Record<string, number> = {};

    const inferSpeechMood = (text: string) => {
      const value = text.toLowerCase();
      if (/\b(guilt(?:y)?|my fault|regret(?:ful)?)\b/.test(value)) return 'guilty';
      if (/\b(frustrat(?:ed|ing|ion)s?|annoyed|furious|unacceptable)\b/.test(value)) return 'frustrated';
      if (/\b(angry|anger|mad)\b/.test(value)) return 'angry';
      if (/\b(sad|sorry|unfortunate|disappoint(?:ed|ing)|grief|miss you|heartbroken)\b/.test(value)) return 'sad';
      if (/\b(wow|whoa|surpris(?:e|ed|ing)|unexpected|incredible|no way)\b/.test(value)) return 'surprised';
      if (/\b(happy|glad|great|wonderful|awesome|excited|love|yay|excellent|congratulations)\b/.test(value)) return 'happy';
      if (/\?$/.test(value.trim()) || /\b(why|how|what|who|where|when|which|curious)\b/.test(value)) return 'curious';
      return 'calm';
    };

    const animate = () => {
      if (disposed) return;
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(clock.getDelta(), 0.033);
      const elapsed = clock.elapsedTime;

      if (vrm) {
        // Cursor eye-tracking (subtle, human-like)
        lookAtTarget.position.set(
          pointerRef.current.x * 0.45,
          1.42 - pointerRef.current.y * 0.25,
          2.0
        );

        const isSpeaking = stateRef.current === 'speaking';
        const isListening = stateRef.current === 'listening';
        if (speechTextRef.current !== lastSpeechTextSeen) {
          lastSpeechTextSeen = speechTextRef.current;
          if (lastSpeechTextSeen.trim()) lastSpeechAt = performance.now();
        }
        if (isSpeaking && speechTextRef.current.trim()) lastSpeechAt = performance.now();
        const hasRecentSpeechMood = performance.now() - lastSpeechAt < 1800;
        const spokenMood = hasRecentSpeechMood ? inferSpeechMood(speechTextRef.current) : 'calm';
        const expressive = isSpeaking || hasRecentSpeechMood;
        const moodBeat = Math.sin(elapsed * 2.2);
        const happyGesture = expressive && spokenMood === 'happy' ? 1 : 0;
        const angryGesture = expressive && (spokenMood === 'angry' || spokenMood === 'frustrated') ? 1 : 0;
        const sadGesture = expressive && (spokenMood === 'sad' || spokenMood === 'guilty') ? 1 : 0;
        const surprisedGesture = expressive && spokenMood === 'surprised' ? 1 : 0;
        const action = companionActionRef.current;
        const actionElapsed = actionStartedAtRef.current
          ? (performance.now() - actionStartedAtRef.current) / 1000
          : 0;
        const isDancing = action === 'dance';
        const isApproaching = action === 'approach';
        const walkBlend = isApproaching ? 1 - THREE.MathUtils.smoothstep(actionElapsed, 1.2, 2) : 0;
        const locomotion = isDancing ? 1 : walkBlend;
        const dancePhase = elapsed * 5.4;
        const walkPhase = actionElapsed * 7.2;
        const danceBeat = Math.sin(dancePhase);
        const walkBeat = Math.sin(walkPhase);
        approachOffset = THREE.MathUtils.lerp(
          approachOffset,
          isApproaching ? 0.18 : 0,
          1 - Math.exp(-dt * 2.2)
        );
        vrm.scene.position.z = baseAvatarZ + approachOffset;
        const targetEnergy = isSpeaking ? Math.min(1, audioLevelRef.current * 1.8) : 0;
        smoothEnergy = THREE.MathUtils.lerp(smoothEnergy, targetEnergy, 0.14);
        const idleSway = Math.sin(elapsed * 0.72) * 0.012;
        const listeningNod = isListening ? Math.sin(elapsed * 1.35) * 0.012 : 0;
        const speakingNod = isSpeaking ? Math.sin(elapsed * 2.1) * 0.014 : 0;
        const weightShift = Math.sin(elapsed * 0.48) * 0.014 + danceBeat * 0.16 * (isDancing ? 1 : 0);
        const legSway = Math.sin(elapsed * 0.8) * 0.012 + walkBeat * 0.18 * locomotion;

        // Gentle, natural human-like arm pose & subtle gestures
        const leftUpperArm = vrm.humanoid?.getNormalizedBoneNode('leftUpperArm');
        const rightUpperArm = vrm.humanoid?.getNormalizedBoneNode('rightUpperArm');
        const leftLowerArm = vrm.humanoid?.getNormalizedBoneNode('leftLowerArm');
        const rightLowerArm = vrm.humanoid?.getNormalizedBoneNode('rightLowerArm');
        const armSway = isDancing ? 0.18 : isSpeaking ? 0.045 + smoothEnergy * 0.035 : 0.015;
        const openArms = happyGesture * (0.2 + Math.max(0, moodBeat) * 0.16) + surprisedGesture * 0.32;
        if (leftUpperArm) {
          leftUpperArm.rotation.z = -1.22 - Math.sin(elapsed * 1.3) * armSway + danceBeat * 0.38 * (isDancing ? 1 : 0) + openArms - sadGesture * 0.12;
          leftUpperArm.rotation.x = (isSpeaking ? Math.sin(elapsed * 1.1) * 0.04 : 0) + walkBeat * 0.16 * locomotion - sadGesture * 0.08;
        }
        if (rightUpperArm) {
          rightUpperArm.rotation.z = 1.22 + Math.sin(elapsed * 1.3) * armSway - danceBeat * 0.38 * (isDancing ? 1 : 0) - openArms + sadGesture * 0.12;
          rightUpperArm.rotation.x = (isSpeaking ? Math.cos(elapsed * 1.1) * 0.04 : 0) - walkBeat * 0.16 * locomotion - sadGesture * 0.08;
        }
        if (leftLowerArm) leftLowerArm.rotation.z = -0.14 - (isSpeaking ? smoothEnergy * 0.08 : 0) + Math.max(0, danceBeat) * 0.2 * (isDancing ? 1 : 0) - angryGesture * (0.18 + Math.max(0, moodBeat) * 0.06);
        if (rightLowerArm) rightLowerArm.rotation.z = 0.14 + (isSpeaking ? smoothEnergy * 0.08 : 0) + Math.max(0, -danceBeat) * 0.2 * (isDancing ? 1 : 0) + angryGesture * (0.18 + Math.max(0, moodBeat) * 0.06);
        const leftHand = vrm.humanoid?.getNormalizedBoneNode('leftHand');
        const rightHand = vrm.humanoid?.getNormalizedBoneNode('rightHand');
        if (leftHand) leftHand.rotation.x = isDancing ? Math.sin(dancePhase * 1.5) * 0.18 : happyGesture ? Math.sin(elapsed * 4.5) * 0.22 : angryGesture ? 0.16 : sadGesture ? -0.1 : isSpeaking ? Math.sin(elapsed * 2) * 0.045 : 0;
        if (rightHand) rightHand.rotation.x = isDancing ? Math.cos(dancePhase * 1.5) * 0.18 : happyGesture ? Math.cos(elapsed * 4.5) * 0.22 : angryGesture ? -0.16 : sadGesture ? -0.1 : isSpeaking ? Math.cos(elapsed * 2) * 0.045 : 0;

        // Small stance adjustments keep the full-body rig alive without
        // making Yuna walk in place or sliding her feet across the screen.
        const hips = vrm.humanoid?.getNormalizedBoneNode('hips');
        if (hips) {
          hips.rotation.z = weightShift + walkBeat * 0.035 * walkBlend;
          hips.rotation.y = Math.sin(elapsed * 0.32) * 0.012 + danceBeat * 0.12 * (isDancing ? 1 : 0);
          hips.rotation.x = Math.abs(danceBeat) * 0.045 * (isDancing ? 1 : 0) + Math.max(0, -walkBeat) * 0.025 * walkBlend;
          hips.position.y = baseHipsY + (Math.abs(danceBeat) * 0.045 * (isDancing ? 1 : 0) + Math.abs(walkBeat) * 0.018 * walkBlend);
        }
        const spine = vrm.humanoid?.getNormalizedBoneNode('spine');
        if (spine) {
          spine.rotation.x = Math.sin(elapsed * 1.5) * 0.008 + Math.abs(danceBeat) * 0.035 * (isDancing ? 1 : 0);
          spine.rotation.y = danceBeat * 0.08 * (isDancing ? 1 : 0);
        }
        const upperChest = vrm.humanoid?.getNormalizedBoneNode('upperChest');
        if (upperChest) {
          upperChest.rotation.z = -weightShift * 0.35 + danceBeat * 0.07 * (isDancing ? 1 : 0);
          upperChest.rotation.y = -danceBeat * 0.06 * (isDancing ? 1 : 0);
        }
        const leftUpperLeg = vrm.humanoid?.getNormalizedBoneNode('leftUpperLeg');
        const rightUpperLeg = vrm.humanoid?.getNormalizedBoneNode('rightUpperLeg');
        const leftLowerLeg = vrm.humanoid?.getNormalizedBoneNode('leftLowerLeg');
        const rightLowerLeg = vrm.humanoid?.getNormalizedBoneNode('rightLowerLeg');
        const leftFoot = vrm.humanoid?.getNormalizedBoneNode('leftFoot');
        const rightFoot = vrm.humanoid?.getNormalizedBoneNode('rightFoot');
        if (leftUpperLeg) leftUpperLeg.rotation.x = legSway + (isSpeaking ? 0.008 : 0) + danceBeat * 0.2 * (isDancing ? 1 : 0);
        if (rightUpperLeg) rightUpperLeg.rotation.x = -legSway - (isSpeaking ? 0.008 : 0) - danceBeat * 0.2 * (isDancing ? 1 : 0);
        if (leftLowerLeg) leftLowerLeg.rotation.x = Math.max(0, -legSway) * 0.4 + Math.max(0, -danceBeat) * 0.22 * (isDancing ? 1 : 0);
        if (rightLowerLeg) rightLowerLeg.rotation.x = Math.max(0, legSway) * 0.4 + Math.max(0, danceBeat) * 0.22 * (isDancing ? 1 : 0);
        if (leftFoot) leftFoot.rotation.x = -legSway * 0.25 - Math.max(0, -danceBeat) * 0.12 * (isDancing ? 1 : 0);
        if (rightFoot) rightFoot.rotation.x = legSway * 0.25 - Math.max(0, danceBeat) * 0.12 * (isDancing ? 1 : 0);

        // Smooth breathing & subtle upper-body/head motion
        const chest = vrm.humanoid?.getNormalizedBoneNode('chest');
        if (chest) {
          chest.rotation.x = Math.sin(elapsed * 1.5) * 0.012 + listeningNod * 0.25;
          chest.rotation.y = Math.sin(elapsed * 0.9) * (isSpeaking ? 0.025 : 0.008);
          chest.rotation.z = -sadGesture * 0.045 + happyGesture * Math.max(0, moodBeat) * 0.025;
        }
        const head = vrm.humanoid?.getNormalizedBoneNode('head');
        if (head) {
          head.rotation.y = THREE.MathUtils.lerp(
            head.rotation.y,
            pointerRef.current.x * 0.09 + idleSway + (isSpeaking ? Math.sin(elapsed * 1.3) * 0.03 : 0) + danceBeat * 0.09 * (isDancing ? 1 : 0),
            0.08
          );
          head.rotation.x = THREE.MathUtils.lerp(
            head.rotation.x,
            pointerRef.current.y * 0.06 + listeningNod + speakingNod + Math.sin(dancePhase * 2) * 0.07 * (isDancing ? 1 : 0) + walkBeat * 0.025 * walkBlend + sadGesture * 0.08 - surprisedGesture * 0.035,
            0.08
          );
        }

        // Blend the VRM's authored emotion shapes to the current voice state.
        // Speech text selects among the model's happy, sad, angry, surprised,
        // and relaxed expressions; listening and thinking use gentler blends.
        const moodTargets: Record<string, number> = {
          happy: isListening ? 0.16 : 0.08,
          sad: 0,
          angry: 0,
          surprised: stateRef.current === 'connecting' ? 0.12 : 0,
          relaxed: isListening ? 0.2 : stateRef.current === 'thinking' ? 0.16 : 0.12,
        };
        if (expressive) {
          const emotionProfiles: Record<string, Partial<Record<string, number>>> = {
            happy: { happy: 0.78, relaxed: 0.08 },
            sad: { sad: 0.76, happy: 0, relaxed: 0.08 },
            angry: { angry: 0.74, happy: 0, relaxed: 0.02 },
            frustrated: { angry: 0.62, sad: 0.18, happy: 0 },
            guilty: { sad: 0.55, relaxed: 0.28, happy: 0 },
            surprised: { surprised: 0.78, happy: 0.08 },
            curious: { relaxed: 0.42, surprised: 0.12 },
            calm: { relaxed: 0.24, happy: 0.12 },
          };
          Object.assign(moodTargets, emotionProfiles[spokenMood] || emotionProfiles.calm);
        }
        const expressionBlend = 1 - Math.exp(-dt * 5);
        Object.entries(moodTargets).forEach(([name, target]) => {
          const current = expressionWeights[name] ?? 0;
          const next = THREE.MathUtils.lerp(current, target, expressionBlend);
          expressionWeights[name] = next;
          if (vrm?.expressionManager?.getExpression(name)) {
            vrm.expressionManager.setValue(name, next);
          }
        });

        // Periodic blinking
        const blinkCycle = elapsed % 4.2;
        const blinkValue =
          blinkCycle > 4.02 ? Math.sin(((blinkCycle - 4.02) / 0.18) * Math.PI) : 0;
        vrm.expressionManager?.setValue('blink', Math.max(0, Math.min(1, blinkValue)));

        // Smooth, natural lip-sync
        const mouthOpen = isSpeaking
          ? Math.min(0.85, smoothEnergy * 0.9 + Math.abs(Math.sin(elapsed * 8)) * 0.14)
          : 0;
        vrm.expressionManager?.setValue('aa', mouthOpen);
        vrm.expressionManager?.setValue('ih', isSpeaking ? mouthOpen * 0.25 : 0);
        vrm.expressionManager?.setValue('ou', isSpeaking ? Math.abs(Math.cos(elapsed * 6)) * 0.15 : 0);

        vrm.update(dt);
      }

      renderer.render(scene, camera);
    };
    animate();

    const onResize = () => {
      if (!host) return;
      const w = host.clientWidth || window.innerWidth;
      const h = host.clientHeight || window.innerHeight;
      frameCamera(w, h);
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', onResize);

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      renderer.dispose();
    };
  }, [mode, vrmUrl]);

  const ambientGlow = useMemo(() => {
    switch (state) {
      case 'speaking':
        return 'radial-gradient(circle at 50% 42%, rgba(212, 175, 55, 0.28) 0%, rgba(212, 175, 55, 0.06) 40%, transparent 72%)';
      case 'listening':
        return 'radial-gradient(circle at 50% 42%, rgba(45, 212, 191, 0.24) 0%, rgba(16, 185, 129, 0.06) 40%, transparent 72%)';
      case 'thinking':
        return 'radial-gradient(circle at 50% 42%, rgba(139, 92, 246, 0.24) 0%, rgba(139, 92, 246, 0.06) 40%, transparent 72%)';
      default:
        return 'radial-gradient(circle at 50% 42%, rgba(148, 163, 184, 0.14) 0%, transparent 68%)';
    }
  }, [state]);

  const activeVideoSrc =
    state === 'speaking'
      ? customVideos.speaking
      : state === 'thinking'
      ? customVideos.thinking
      : customVideos.idle;

  return (
    <div className="absolute inset-0 overflow-hidden select-none pointer-events-none">
      <div
        className="absolute inset-0 transition-all duration-700"
        style={{ background: ambientGlow }}
      />

      <div className="absolute inset-0">
        {PARTICLES.map((p) => (
          <span
            key={p.id}
            className="dust-particle absolute rounded-full bg-[#F5F2EB]/40"
            style={
              {
                left: p.left,
                top: p.top,
                width: `${p.size}px`,
                height: `${p.size}px`,
                '--dur': p.dur,
                '--delay': p.delay,
              } as React.CSSProperties
            }
          />
        ))}
      </div>

      <div
        className="absolute inset-0 flex items-center justify-center transition-transform duration-200 ease-out"
        style={{
          transform: `perspective(1200px) translate3d(${parallax.tx}px, ${parallax.ty}px, 0) rotateX(${parallax.rx}deg) rotateY(${parallax.ry}deg)`,
        }}
      >
        {mode === 'vrm' && vrmUrl ? (
          <div ref={canvasHostRef} className="w-full h-full" />
        ) : activeVideoSrc ? (
          <video
            src={activeVideoSrc}
            autoPlay
            loop
            muted
            playsInline
            className="h-full w-full object-contain"
          />
        ) : null}
      </div>
    </div>
  );
};
