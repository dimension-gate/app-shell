import { mount, signal, Text, View } from "nsh";
// Dimension Gate 打包时会用当前环境（test / prod）的值覆盖这个文件；本地 `nsh run` 用仓库里的默认值。
import env from "./appshell.env.json";

function App() {
  const count = signal(0);
  return (
    <View class="flex-1 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] items-center justify-center gap-4 bg-background">
      <Text class="text-3xl font-semibold text-foreground">{count()}</Text>
      <View
        onPress={() => count.update((c) => c + 1)}
        role="button"
        class="rounded-(--radius) bg-primary px-5 py-3 active:bg-primary/90"
      >
        <Text class="text-lg text-primary-foreground">Tap</Text>
      </View>
      <Text class="text-sm text-muted-foreground">
        {`${env.environment} · ${env.version} (${env.build}) · ${env.values.apiOrigin}`}
      </Text>
    </View>
  );
}

mount(App);
