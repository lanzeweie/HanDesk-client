# release 包开了 R8：插件类靠 JNI 反射实例化、Activity 靠 manifest 声明，
# 注解与未直接引用的方法都可能被裁掉，整包 keep 最省事。
-keep class com.handeck.scanner.** { *; }
