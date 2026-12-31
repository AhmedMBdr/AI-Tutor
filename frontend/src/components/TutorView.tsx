import { useTutorSessionLifecycle } from "../hooks/useTutorSessionLifecycle";
import { useVoiceTutor } from "../hooks/useVoiceTutor";
import { ReflectionModal } from "./reflection/ReflectionModal";
import { LessonLauncher } from "./tutor/LessonLauncher";
import { LiveTutorLayout } from "./tutor/LiveTutorLayout";

export function TutorView() {
  const voice = useVoiceTutor();
  const lifecycle = useTutorSessionLifecycle();

  return (
    <>
      {lifecycle.showLauncher ? (
        <LessonLauncher
          handoffs={lifecycle.handoffs}
          loadingHandoffs={lifecycle.loadingHandoffs}
          launcherError={lifecycle.launcherError}
          onStartLecture={lifecycle.handleStartLecture}
          onResume={lifecycle.handleResume}
        />
      ) : (
        <LiveTutorLayout
          voice={voice}
          onBackToLauncher={lifecycle.handleBackToLauncher}
          onEquationModeChange={lifecycle.handleEquationModeChange}
          onResume={lifecycle.handleResume}
        />
      )}
      <ReflectionModal onClose={() => void lifecycle.handleBackToLauncher()} />
    </>
  );
}
